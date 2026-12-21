import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { PriceCorrection, PriceEvent } from "./chain.ts";

/**
 * Job lifecycle (write-ahead):
 *   queued ──sign──▶ signed (tx_hash persisted) ──send──▶ sent ──▶ confirmed
 *                                                         └──▶ already-applied | failed
 *   queued ──older than the max job age──▶ expired (recorded as a missed round, never backfilled)
 * The hash is written BEFORE the network call, so a crash at any point is recoverable by
 * asking the RPC about that exact hash instead of blindly submitting a second transaction.
 */
export type JobStatus = "queued" | "signed" | "sent" | "confirmed" | "already-applied" | "failed" | "expired";

export interface Job {
  idem_key: string;
  round: number;
  price: string;
  status: JobStatus;
  contract_id: string | null;
  tx_hash: string | null;
  /** Signed envelope; resending it reuses the same hash, so the network dedupes it. */
  tx_xdr: string | null;
  tx_max_time: number | null;
  attempts: number;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export class Store {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS jobs (
        idem_key    TEXT PRIMARY KEY,
        round       INTEGER NOT NULL,
        price       TEXT NOT NULL,
        status      TEXT NOT NULL,
        contract_id TEXT,
        tx_hash     TEXT,
        tx_xdr      TEXT,
        tx_max_time INTEGER,
        attempts    INTEGER NOT NULL DEFAULT 0,
        last_error  TEXT,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS jobs_open ON jobs(status) WHERE status IN ('queued','signed','sent');
      CREATE TABLE IF NOT EXISTS events (
        id              TEXT PRIMARY KEY,
        contract_id     TEXT NOT NULL,
        round           INTEGER NOT NULL,
        price           TEXT NOT NULL,
        emitted_at      INTEGER,
        payload_version INTEGER NOT NULL,
        ledger          INTEGER NOT NULL,
        ledger_closed_at TEXT NOT NULL,
        tx_hash         TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS events_round ON events(round DESC);
      CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS index_gaps (
        from_ledger INTEGER NOT NULL,
        to_ledger   INTEGER NOT NULL,
        detected_at TEXT NOT NULL,
        PRIMARY KEY (from_ledger, to_ledger)
      );
    `);
    // Added with correct_last_price: the price the relayer first published, when the admin corrected it.
    const columns = this.db.prepare(`PRAGMA table_info(events)`).all() as { name: string }[];
    if (!columns.some((c) => c.name === "corrected_from")) {
      this.db.exec(`ALTER TABLE events ADD COLUMN corrected_from TEXT`);
    }
  }

  /**
   * Idempotent insert. Returns the existing job when the key is already known, plus whether the
   * payload matches (a reused key with a different payload is a client bug → 409 at the API).
   */
  enqueue(idemKey: string, round: number, price: bigint): { job: Job; created: boolean; conflict: boolean } {
    const now = new Date().toISOString();
    const res = this.db
      .prepare(
        `INSERT INTO jobs (idem_key, round, price, status, created_at, updated_at)
         VALUES (?, ?, ?, 'queued', ?, ?) ON CONFLICT(idem_key) DO NOTHING`
      )
      .run(idemKey, round, price.toString(), now, now);
    const job = this.job(idemKey)!;
    return {
      job,
      created: Number(res.changes) === 1,
      conflict: job.round !== round || job.price !== price.toString(),
    };
  }

  job(idemKey: string): Job | undefined {
    return this.db.prepare(`SELECT * FROM jobs WHERE idem_key = ?`).get(idemKey) as Job | undefined;
  }

  openJobs(): Job[] {
    return this.db
      .prepare(`SELECT * FROM jobs WHERE status IN ('queued','signed','sent') ORDER BY round ASC`)
      .all() as unknown as Job[];
  }

  /** Price of the newest round known to be on-chain: the deviation check's reference after a restart. */
  lastAppliedPrice(): bigint | undefined {
    const row = this.db
      .prepare(`SELECT price FROM jobs WHERE status IN ('confirmed','already-applied') ORDER BY round DESC LIMIT 1`)
      .get() as { price: string } | undefined;
    return row ? BigInt(row.price) : undefined;
  }

  /** Newest round sent or on its way (not failed or expired): the reference for deviation and heartbeat. */
  lastPublished(): { round: number; price: bigint } | undefined {
    const row = this.db
      .prepare(
        `SELECT round, price FROM jobs WHERE status IN ('queued','signed','sent','confirmed','already-applied')
         ORDER BY round DESC LIMIT 1`
      )
      .get() as { round: number; price: string } | undefined;
    return row ? { round: Number(row.round), price: BigInt(row.price) } : undefined;
  }

  recentJobs(limit: number): Job[] {
    return this.db.prepare(`SELECT * FROM jobs ORDER BY round DESC LIMIT ?`).all(limit) as unknown as Job[];
  }

  update(idemKey: string, fields: Partial<Omit<Job, "idem_key">>): void {
    const keys = Object.keys(fields);
    const sets = [...keys.map((k) => `${k} = ?`), "updated_at = ?"].join(", ");
    const values = keys.map((k) => (fields as Record<string, string | number | null>)[k] ?? null);
    this.db.prepare(`UPDATE jobs SET ${sets} WHERE idem_key = ?`).run(...values, new Date().toISOString(), idemKey);
  }

  /** Event ids are globally unique (ledger/tx/op/event), so re-indexing a range is a no-op. */
  saveEvents(events: PriceEvent[]): number {
    const stmt = this.db.prepare(
      `INSERT INTO events (id, contract_id, round, price, emitted_at, payload_version, ledger, ledger_closed_at, tx_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`
    );
    let inserted = 0;
    for (const e of events) {
      const r = stmt.run(
        e.id,
        e.contractId,
        e.round,
        e.price.toString(),
        e.emittedAt ?? null,
        e.payloadVersion,
        e.ledger,
        e.ledgerClosedAt,
        e.txHash
      );
      inserted += Number(r.changes);
    }
    return inserted;
  }

  /**
   * Rewrites the price of each corrected round and keeps the first published one in `corrected_from`. A round's
   * price event always comes before its correction (an earlier ledger), so it is already stored. Re-applying the
   * same correction is a no-op.
   */
  applyCorrections(corrections: PriceCorrection[]): number {
    const stmt = this.db.prepare(
      `UPDATE events SET corrected_from = COALESCE(corrected_from, price), price = ?
       WHERE contract_id = ? AND round = ? AND price <> ?`
    );
    let applied = 0;
    for (const c of corrections) {
      applied += Number(stmt.run(c.newPrice.toString(), c.contractId, c.round, c.newPrice.toString()).changes);
    }
    return applied;
  }

  prices(limit: number, contractId?: string): unknown[] {
    return contractId
      ? this.db.prepare(`SELECT * FROM events WHERE contract_id = ? ORDER BY ledger DESC LIMIT ?`).all(contractId, limit)
      : this.db.prepare(`SELECT * FROM events ORDER BY ledger DESC LIMIT ?`).all(limit);
  }

  eventCounts(): Record<string, number> {
    const rows = this.db
      .prepare(`SELECT contract_id, COUNT(*) AS n FROM events GROUP BY contract_id`)
      .all() as { contract_id: string; n: number }[];
    return Object.fromEntries(rows.map((r) => [r.contract_id, Number(r.n)]));
  }

  /** Ledgers [from, to] the indexer could not read because the RPC had already dropped them. Idempotent. */
  recordGap(fromLedger: number, toLedger: number): void {
    this.db
      .prepare(`INSERT INTO index_gaps (from_ledger, to_ledger, detected_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`)
      .run(fromLedger, toLedger, new Date().toISOString());
  }

  gaps(): { fromLedger: number; toLedger: number; detectedAt: string }[] {
    const rows = this.db.prepare(`SELECT * FROM index_gaps ORDER BY from_ledger`).all() as {
      from_ledger: number;
      to_ledger: number;
      detected_at: string;
    }[];
    return rows.map((r) => ({ fromLedger: Number(r.from_ledger), toLedger: Number(r.to_ledger), detectedAt: r.detected_at }));
  }

  get(k: string): string | undefined {
    return (this.db.prepare(`SELECT v FROM kv WHERE k = ?`).get(k) as { v: string } | undefined)?.v;
  }

  set(k: string, v: string): void {
    this.db.prepare(`INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`).run(k, v);
  }
}
