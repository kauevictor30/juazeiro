// Types mirror the responses of src/api.ts, src/store.ts, src/guard.ts and src/artifacts.ts in the backend.

export type JobStatus = "queued" | "signed" | "sent" | "confirmed" | "already-applied" | "failed" | "expired";

export interface GuardSnapshot {
  writable: boolean;
  reason: string;
  contractId: string;
  artifactWasmHash: string;
  onChainWasmHash?: string; // omitted when the RPC check failed (src/guard.ts)
  checkedAt: string;
}

export interface Health {
  status: "ok" | "degraded";
  writes: "enabled" | "paused" | "disabled (read-only)";
  reads: "enabled";
  guard: GuardSnapshot | null; // null when the backend runs with JUAZEIRO_READ_ONLY=1 (no signer, no guard)
  contract: { name: string; network: string; contractId: string; wasmHash: string; upgradeStrategy: string };
  indexer: { latestLedger: number };
  rpc: { url: string; networkPassphrase: string } | null; // public RPC from caatinga.config.ts, for the wallet card
}

export interface PriceEvent {
  id: string;
  contract_id: string;
  round: number;
  price: string; // integer string, 7 decimals
  emitted_at: number | null;
  payload_version: 1 | 2 | 3;
  corrected_from: string | null; // first published price when the admin corrected the round
  ledger: number;
  ledger_closed_at: string;
  tx_hash: string;
}

export interface LineageMember {
  contractId: string;
  wasmHash: string;
  deployedAt?: string;
  supersededAt?: string;
  reason?: string;
  upgradeType: string;
  current: boolean;
  indexedEvents: number;
}

export interface Lineage {
  contract: string;
  network: string;
  members: LineageMember[];
  gaps: { fromLedger: number; toLedger: number; detectedAt: string }[]; // ledgers the indexer never read
}

export interface Job {
  idem_key: string;
  round: number;
  price: string;
  status: JobStatus;
  contract_id: string | null;
  tx_hash: string | null;
  tx_max_time: number | null;
  attempts: number;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, { signal, headers: { accept: "application/json" } });
  if (!res.ok) throw new HttpError(res.status, `${path} responded ${res.status}`);
  return (await res.json()) as T;
}

export const fetchHealth = (s?: AbortSignal) => getJson<Health>("/health", s);
export const fetchPrices = async (s?: AbortSignal) => (await getJson<{ items: PriceEvent[] }>("/v1/prices?limit=100", s)).items;
export const fetchLineage = (s?: AbortSignal) => getJson<Lineage>("/v1/lineage", s);
export const fetchJobs = async (s?: AbortSignal) => (await getJson<{ items: Job[] }>("/v1/jobs?limit=20", s)).items;

/** Resolves to null on 404 `no_prices_indexed_yet` (empty state, not an error). */
export async function fetchLatestPrice(s?: AbortSignal): Promise<PriceEvent | null> {
  try {
    return await getJson<PriceEvent>("/v1/prices/latest", s);
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) return null;
    throw err;
  }
}

export interface SubmitOutcome {
  status: number;
  body: { replayed?: boolean; job?: Job; error?: string; reason?: string };
}

export async function submitRound(token: string, idempotencyKey: string, round: number, price: string): Promise<SubmitOutcome> {
  const res = await fetch("/v1/rounds", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": idempotencyKey, authorization: `Bearer ${token}` },
    body: JSON.stringify({ round, price }),
  });
  const body = (await res.json().catch(() => ({ error: "non_json_response" }))) as SubmitOutcome["body"];
  return { status: res.status, body };
}
