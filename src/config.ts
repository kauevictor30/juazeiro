import path from "node:path";

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`${name} must be a number, got "${raw}"`);
  return value;
}

/**
 * Network RPC and passphrase are NOT duplicated here: they are read from caatinga.config.ts
 * at startup (see main.ts). Only service-level knobs live in the environment.
 */
export const config = {
  projectDir: path.resolve(process.env.JUAZEIRO_PROJECT_DIR ?? process.cwd()),
  network: process.env.JUAZEIRO_NETWORK ?? "testnet",
  contract: process.env.JUAZEIRO_CONTRACT ?? "oracle",
  /** Optional override, e.g. to route traffic through scripts/flaky-rpc.ts. */
  rpcUrlOverride: process.env.JUAZEIRO_RPC_URL,
  port: num("PORT", 8790),
  dbPath: path.resolve(process.env.JUAZEIRO_DB ?? "./data/juazeiro.db"),
  roundMs: num("JUAZEIRO_ROUND_MS", 30_000),
  /** "median" of CoinGecko, Kraken and Coinbase; "coingecko" alone; "mock" for offline demos. */
  priceSource: (process.env.JUAZEIRO_PRICE_SOURCE ?? "median") as "median" | "coingecko" | "mock",
  /** CoinGecko readings older than this are rejected (stale source). */
  maxPriceAgeMs: num("JUAZEIRO_MAX_PRICE_AGE_MS", 300_000),
  /** A round moving more than this from the last accepted price needs a confirming reading. */
  maxDeviationPct: num("JUAZEIRO_MAX_DEVIATION_PCT", 10),
  /** Publish when the price moved more than this (%) since the last published round. */
  publishDeviationPct: num("JUAZEIRO_PUBLISH_DEVIATION_PCT", 0.5),
  /** Publish at least this often even when the price is flat. Plus roundMs, it must stay within the contract resolution (300 s). */
  heartbeatMs: num("JUAZEIRO_HEARTBEAT_MS", 240_000),
  /** Queued jobs older than this expire instead of landing late. Must stay under the contract's MAX_AGE_SECS (300s). */
  maxJobAgeMs: num("JUAZEIRO_MAX_JOB_AGE_MS", 120_000),
  /** Bearer token for POST /v1/rounds. Unset = the route is off (fail closed). */
  apiToken: process.env.JUAZEIRO_API_TOKEN || undefined,
  guardIntervalMs: num("JUAZEIRO_GUARD_INTERVAL_MS", 3_000),
  indexerIntervalMs: num("JUAZEIRO_INDEXER_INTERVAL_MS", 5_000),
  backfillLedgers: num("JUAZEIRO_BACKFILL_LEDGERS", 2_000),
  /** Indexer + API only: no signer is loaded and nothing is written on-chain. */
  readOnly: process.env.JUAZEIRO_READ_ONLY === "1",
  /** Optional: serve the built dashboard (e.g. ./web/dist) from the same port as the API. */
  webDir: process.env.JUAZEIRO_WEB_DIR ? path.resolve(process.env.JUAZEIRO_WEB_DIR) : undefined,
  /** Failure injection for the demo: exit right after the tx hash is persisted, before send. */
  faultCrashAfterSign: process.env.JUAZEIRO_FAULT_CRASH_AFTER_SIGN === "1",
};
