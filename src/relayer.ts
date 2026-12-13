import { TransactionBuilder, type Keypair, type Transaction } from "@stellar/stellar-sdk";
import type { ArtifactRegistry } from "./artifacts.ts";
import { short } from "./artifacts.ts";
import { ChainError, envelopeWasmHash, type Chain } from "./chain.ts";
import type { UpgradeGuard } from "./guard.ts";
import { logger } from "./log.ts";
import { PriceSanity, type PriceFeed } from "./price-feed.ts";
import { withRetry } from "./retry.ts";
import type { Job, Store } from "./store.ts";

const log = logger("relayer");
const MAX_ATTEMPTS = 10;

export interface RelayerOptions {
  roundMs: number;
  maxDeviationPct: number;
  faultCrashAfterSign: boolean;
}

/**
 * Oracle relayer. Each time slot of `roundMs` is one round; its idempotency key is `round:<n>`,
 * so restarts inside a slot never create a second job. Jobs run one at a time (a single signer
 * account means a single sequence number), through the write-ahead lifecycle in store.ts.
 *
 * Three layers of idempotency, outermost first:
 *   1. SQLite primary key on the idempotency key (no duplicate jobs)
 *   2. persisted signed envelope (a resend has the same hash → network dedupes)
 *   3. the contract itself rejects `round <= last_round` (StaleRound)
 */
export class Relayer {
  private loop: NodeJS.Timeout | undefined;
  private busy = false;
  private lastRound = 0;
  private readonly sanity: PriceSanity;

  constructor(
    private readonly store: Store,
    private readonly chain: Chain,
    private readonly registry: ArtifactRegistry,
    private readonly guard: UpgradeGuard,
    private readonly signer: Keypair,
    private readonly feed: PriceFeed,
    private readonly opts: RelayerOptions
  ) {
    this.sanity = new PriceSanity(opts.maxDeviationPct);
  }

  start(): void {
    const recovering = this.store.openJobs();
    if (recovering.length) {
      log.warn(`recovering ${recovering.length} unfinished job(s) from a previous run`, {
        jobs: recovering.map((j) => `${j.idem_key}:${j.status}${j.tx_hash ? `@${short(j.tx_hash)}` : ""}`),
      });
    }
    this.loop = setInterval(() => void this.tick(), 1_000);
  }

  stop(): void {
    clearInterval(this.loop);
  }

  /** Same path for the scheduler and for POST /v1/rounds. */
  enqueue(idemKey: string, round: number, price: bigint) {
    const result = this.store.enqueue(idemKey, round, price);
    if (result.created) log.info(`queued ${idemKey}`, { price: price.toString() });
    return result;
  }

  private async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.scheduleRound();
      // Strictly in round order: the contract rejects round <= last_round, so a later round that
      // overtook a pending one (re-queued after a rebuild or a failed tx) would make it stale and
      // leave a gap. Stop at the first job still open; the next tick starts again from it.
      for (const job of this.store.openJobs()) {
        await this.process(job);
        if (isOpen(this.store.job(job.idem_key))) break;
      }
    } catch (err) {
      log.error("tick failed", { error: errMsg(err) });
    } finally {
      this.busy = false;
    }
  }

  private async scheduleRound(): Promise<void> {
    const round = Math.floor(Date.now() / this.opts.roundMs);
    if (round <= this.lastRound) return;
    this.lastRound = round;
    const key = `round:${round}`;
    if (this.store.job(key)) return;
    try {
      const price = await withRetry(() => this.feed.fetchPrice(), {
        attempts: 3,
        onRetry: (err, n, ms) => log.warn(`price feed retry ${n} in ${ms}ms`, { error: errMsg(err) }),
      });
      const verdict = this.sanity.check(price);
      if (!verdict.ok) {
        log.warn(`skipping round ${round}: price ${price} held back`, { source: this.feed.name, reason: verdict.reason });
        return;
      }
      this.enqueue(key, round, price);
    } catch (err) {
      // Never publish a made-up price: skipping a round is the safe failure.
      log.error(`skipping round ${round}: price feed unavailable`, { source: this.feed.name, error: errMsg(err) });
    }
  }

  private async process(job: Job): Promise<void> {
    try {
      if ((job.status === "signed" || job.status === "sent") && job.tx_hash) {
        await this.reconcile(job);
      } else if (job.status === "queued") {
        await this.submit(job);
      }
    } catch (err) {
      const attempts = job.attempts + 1;
      const failed = attempts >= MAX_ATTEMPTS || (err instanceof ChainError && err.kind === "permanent");
      this.store.update(job.idem_key, {
        attempts,
        last_error: errMsg(err),
        ...(failed ? { status: "failed" as const } : {}),
      });
      if (failed) log.error(`${job.idem_key} failed permanently`, { attempts, error: errMsg(err) });
      else log.warn(`${job.idem_key} will retry on next tick`, { attempts, error: errMsg(err) });
    }
  }

  private async submit(job: Job): Promise<void> {
    if (!this.guard.snapshot.writable) return;
    const guard = await this.guard.check(); // live re-check right before writing
    if (!guard.writable) return;

    const contractId = this.registry.current.contractId;
    let tx: Transaction;
    try {
      tx = await withRetry(() => this.chain.buildSubmit(contractId, this.signer, job.round, BigInt(job.price)), {
        onRetry: (err, n, ms) => log.warn(`${job.idem_key} simulate retry ${n} in ${ms}ms`, { error: errMsg(err) }),
      });
    } catch (err) {
      if (err instanceof ChainError && err.kind === "stale-round") {
        this.store.update(job.idem_key, { status: "already-applied", contract_id: contractId, last_error: null });
        log.info(`${job.idem_key} already on-chain (contract rejected replay) — marked done`);
        return;
      }
      throw err;
    }

    const hash = Buffer.from(tx.hash()).toString("hex");
    this.store.update(job.idem_key, {
      status: "signed",
      contract_id: contractId,
      tx_hash: hash,
      tx_xdr: tx.toXDR(),
      tx_max_time: Number(tx.timeBounds?.maxTime ?? 0),
      attempts: job.attempts + 1,
    });
    log.info(`${job.idem_key} signed + persisted (write-ahead)`, { tx: short(hash), contractId: short(contractId) });

    if (this.opts.faultCrashAfterSign) {
      log.error("FAULT INJECTION: crashing after persisting tx hash, before sending it");
      process.exit(1);
    }

    await this.sendAndConfirm(job.idem_key, tx);
  }

  /** Resume a job whose tx hash is known: ask the network instead of guessing. */
  private async reconcile(job: Job): Promise<void> {
    const hash = job.tx_hash!;
    const { status } = await withRetry(() => this.chain.status(hash));
    if (status === "SUCCESS") {
      this.store.update(job.idem_key, { status: "confirmed", last_error: null });
      log.info(`${job.idem_key} confirmed (recovered by hash)`, { tx: short(hash) });
      return;
    }
    if (status === "FAILED") {
      // Most likely StaleRound; re-simulating classifies it correctly.
      this.store.update(job.idem_key, { status: "queued", tx_hash: null, tx_xdr: null, last_error: "tx failed on-chain" });
      return;
    }
    const expired = !job.tx_max_time || Date.now() / 1000 > job.tx_max_time + 5;
    if (expired || !job.tx_xdr) {
      log.warn(`${job.idem_key} tx ${short(hash)} never landed and expired — rebuilding`);
      this.store.update(job.idem_key, { status: "queued", tx_hash: null, tx_xdr: null });
      return;
    }
    const tx = TransactionBuilder.fromXDR(job.tx_xdr, this.chain.networkPassphrase) as Transaction;
    // The envelope is only valid for the contract and WASM it was simulated against. If an upgrade
    // or redeploy landed since it was signed, rebuild instead of resending. The rebuild reuses the
    // account's sequence number, so at most one of the two can land (and StaleRound backs that up).
    const guard = await this.guard.check();
    if (!guard.writable) return; // upgrade window or RPC trouble: keep the job, look again next tick
    const builtFor = envelopeWasmHash(tx);
    if (job.contract_id !== guard.contractId || builtFor !== guard.onChainWasmHash) {
      log.warn(`${job.idem_key} tx ${short(hash)} was signed for another contract version — rebuilding`, {
        envelope: `${short(job.contract_id ?? undefined)}@${short(builtFor)}`,
        ledger: `${short(guard.contractId)}@${short(guard.onChainWasmHash)}`,
      });
      this.store.update(job.idem_key, { status: "queued", tx_hash: null, tx_xdr: null });
      return;
    }
    log.warn(`${job.idem_key} tx ${short(hash)} not seen on-chain — resending the SAME envelope`);
    await this.sendAndConfirm(job.idem_key, tx);
  }

  private async sendAndConfirm(idemKey: string, tx: Transaction): Promise<void> {
    const hash = await withRetry(() => this.chain.send(tx), {
      onRetry: (err, n, ms) => log.warn(`${idemKey} send retry ${n} in ${ms}ms`, { error: errMsg(err) }),
    });
    this.store.update(idemKey, { status: "sent" });

    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 1_500));
      const { status, ledger } = await withRetry(() => this.chain.status(hash));
      if (status === "SUCCESS") {
        this.store.update(idemKey, { status: "confirmed", last_error: null });
        log.info(`${idemKey} confirmed`, { tx: short(hash), ledger });
        return;
      }
      if (status === "FAILED") {
        this.store.update(idemKey, { status: "queued", tx_hash: null, tx_xdr: null, last_error: "tx failed on-chain" });
        log.warn(`${idemKey} tx failed on-chain — will re-simulate`, { tx: short(hash) });
        return;
      }
    }
    // Still NOT_FOUND: stays "sent"; reconcile() picks it up next tick.
  }
}

function isOpen(job: Job | undefined): boolean {
  return job?.status === "queued" || job?.status === "signed" || job?.status === "sent";
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
