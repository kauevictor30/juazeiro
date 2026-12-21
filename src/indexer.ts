import type { ArtifactRegistry } from "./artifacts.ts";
import { short } from "./artifacts.ts";
import { LedgerRangeError, type Chain } from "./chain.ts";
import { logger } from "./log.ts";
import { withRetry } from "./retry.ts";
import type { Store } from "./store.ts";

const log = logger("indexer");

/**
 * Lineage indexer: follows every contract ID the logical contract ever had (current + artifact
 * history), so a redeploy does not split the price series. Progress is a persisted RPC cursor
 * and inserts are keyed by event id, so restarts and re-scans are idempotent.
 */
export class Indexer {
  private timer: NodeJS.Timeout | undefined;
  private busy = false;
  private ids = "";

  constructor(
    private readonly store: Store,
    private readonly chain: Chain,
    private readonly registry: ArtifactRegistry,
    private readonly backfillLedgers: number
  ) {}

  start(intervalMs: number): void {
    const tick = () => void this.tick();
    tick();
    this.timer = setInterval(tick, intervalMs);
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /**
   * A cursor older than the RPC's retention window (about 7 days on testnet) is refused for good. Restart from the
   * oldest ledger the RPC still has and record the ledgers in between as a gap, instead of retrying forever.
   */
  private async fetchPage(ids: string[], from: { cursor: string } | { startLedger: number }) {
    try {
      return await withRetry(() => this.chain.priceEvents(ids, from));
    } catch (err) {
      if (!(err instanceof LedgerRangeError)) throw err;
      if ("cursor" in from) {
        const lostFrom = cursorLedger(from.cursor);
        this.store.recordGap(lostFrom, err.oldestLedger - 1);
        log.warn(`cursor expired: ledgers ${lostFrom}-${err.oldestLedger - 1} are gone from the RPC, recorded as a gap`, {
          restartAt: err.oldestLedger,
        });
      } else {
        // A backfill wider than the RPC keeps: nothing was being followed yet, so nothing is lost.
        log.info(`backfill starts at the oldest ledger the RPC keeps (${err.oldestLedger})`);
      }
      return await withRetry(() => this.chain.priceEvents(ids, { startLedger: err.oldestLedger }));
    }
  }

  private async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const ids = this.registry.lineageContractIds();
      const key = ids.join(",");
      if (key !== this.ids) {
        if (this.ids) {
          // New member in the lineage: rescan the backfill window so its first events are not missed.
          this.store.set("indexer.cursor", "");
        }
        this.ids = key;
        log.info(`following lineage of ${ids.length} contract id(s)`, { ids: ids.map(short) });
      }

      // Drain pages until caught up.
      for (let page = 0; page < 10; page++) {
        const cursor = this.store.get("indexer.cursor");
        const from = cursor
          ? { cursor }
          : { startLedger: Math.max(1, (await withRetry(() => this.chain.latestLedger())) - this.backfillLedgers) };
        const res = await this.fetchPage(ids, from);
        const inserted = this.store.saveEvents(res.events);
        const corrected = this.store.applyCorrections(res.corrections);
        if (corrected) {
          log.warn(`applied ${corrected} price correction(s) from the admin`, {
            rounds: res.corrections.map((c) => `${c.round}: ${c.oldPrice} -> ${c.newPrice}`),
          });
        }
        this.store.set("indexer.cursor", res.cursor);
        this.store.set("indexer.latestLedger", String(res.latestLedger));
        if (inserted) {
          const last = res.events[res.events.length - 1]!;
          log.info(`indexed ${inserted} new price event(s)`, {
            lastRound: last.round,
            contractId: short(last.contractId),
            payloadVersion: last.payloadVersion,
          });
        }
        if (res.fetched < 200) break;
      }
    } catch (err) {
      log.warn("indexer pass failed, will retry", { error: err instanceof Error ? err.message : String(err) });
    } finally {
      this.busy = false;
    }
  }
}

/** getEvents cursors are TOIDs ("<toid>-<event index>"); the ledger is the TOID's top 32 bits. */
export function cursorLedger(cursor: string): number {
  return Number(BigInt(cursor.split("-")[0]!) >> 32n);
}
