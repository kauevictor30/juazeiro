import type { ArtifactRegistry } from "./artifacts.ts";
import { short } from "./artifacts.ts";
import type { Chain } from "./chain.ts";
import { logger } from "./log.ts";
import { withRetry } from "./retry.ts";

const log = logger("guard");

export interface GuardState {
  writable: boolean;
  reason: string;
  contractId?: string;
  artifactWasmHash?: string;
  onChainWasmHash?: string;
  checkedAt?: string;
}

/**
 * Upgrade Guard — a fail-closed circuit breaker for writes.
 *
 * `ctg upgrade` changes the WASM on-chain first and rewrites caatinga.artifacts.json afterwards.
 * Between those two moments the contract runs code the service has not been told about.
 * The guard compares the ledger's WASM hash with the artifact's on every check and before every
 * write; on any mismatch (or if it cannot tell) writes pause, reads keep working, and writes
 * resume on their own once artifacts and ledger agree again.
 */
export class UpgradeGuard {
  private state: GuardState = { writable: false, reason: "not checked yet" };
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly registry: ArtifactRegistry,
    private readonly chain: Chain,
    private readonly signerPublicKey: string
  ) {}

  get snapshot(): GuardState {
    return this.state;
  }

  async check(): Promise<GuardState> {
    const artifact = this.registry.current;
    const base = { contractId: artifact.contractId, artifactWasmHash: artifact.wasmHash, checkedAt: new Date().toISOString() };

    let onChain: string;
    try {
      // A few quick retries so a single RPC blip does not flap writes off and on.
      onChain = await withRetry(() => this.chain.wasmHash(artifact.contractId), { attempts: 3, baseMs: 250 });
    } catch (err) {
      return this.set({ ...base, writable: false, reason: `cannot verify on-chain WASM (${err instanceof Error ? err.message : err})` });
    }
    if (onChain !== artifact.wasmHash) {
      return this.set({
        ...base,
        onChainWasmHash: onChain,
        writable: false,
        reason: "on-chain WASM differs from artifacts — upgrade in progress or artifacts out of date",
      });
    }

    // The relayer is read from the contract, not from the deploy args: `set_relayer` rotates it in
    // place, so the artifacts can name a key that is no longer trusted.
    let relayer: string;
    try {
      relayer = String(await withRetry(() => this.chain.read(artifact.contractId, "relayer", this.signerPublicKey), { attempts: 3, baseMs: 250 }));
    } catch (err) {
      return this.set({ ...base, onChainWasmHash: onChain, writable: false, reason: `cannot read on-chain relayer (${err instanceof Error ? err.message : err})` });
    }
    if (relayer !== this.signerPublicKey) {
      return this.set({ ...base, onChainWasmHash: onChain, writable: false, reason: `signer ${short(this.signerPublicKey)} is not the contract relayer ${short(relayer)}` });
    }
    return this.set({ ...base, onChainWasmHash: onChain, writable: true, reason: "ledger matches artifacts" });
  }

  start(intervalMs: number): void {
    const tick = () => void this.check();
    tick();
    this.timer = setInterval(tick, intervalMs);
  }

  stop(): void {
    clearInterval(this.timer);
  }

  private set(next: GuardState): GuardState {
    const prev = this.state;
    this.state = next;
    if (prev.writable !== next.writable || prev.reason !== next.reason) {
      const fields = {
        contractId: short(next.contractId),
        artifacts: short(next.artifactWasmHash),
        ledger: short(next.onChainWasmHash),
      };
      if (next.writable) log.info(`WRITES ENABLED: ${next.reason}`, fields);
      else log.warn(`WRITES PAUSED: ${next.reason}`, fields);
    }
    return next;
  }
}
