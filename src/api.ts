import { createHash, timingSafeEqual } from "node:crypto";
import { access, readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import type { ArtifactRegistry } from "./artifacts.ts";
import type { UpgradeGuard } from "./guard.ts";
import { logger } from "./log.ts";
import type { Relayer } from "./relayer.ts";
import type { Store } from "./store.ts";

const log = logger("api");

/**
 * Sent on every response. The CSP keeps scripts first-party and blocks framing (a wallet dApp inside someone else's
 * iframe is the clickjacking setup). Wallets need: https/wss for the RPC and WalletConnect, https frames and popups
 * (Albedo, xBull web), wallet icons from their own hosts, and inline styles from the wallet picker.
 */
const SECURITY_HEADERS: Record<string, string> = {
  "content-security-policy": [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: https:",
    "connect-src 'self' https: wss:",
    "frame-src https:",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join("; "),
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  // Albedo and xBull sign in a popup that posts back to its opener.
  "cross-origin-opener-policy": "same-origin-allow-popups",
};

interface Deps {
  store: Store;
  registry: ArtifactRegistry;
  /** Absent in read-only mode (JUAZEIRO_READ_ONLY=1): no signer, no relayer. */
  writes?: { guard: UpgradeGuard; relayer: Relayer };
  /** Bearer token for POST /v1/rounds; without it the route stays closed. */
  apiToken?: string;
  contract: string;
  network: string;
  /**
   * Public RPC endpoint and passphrase from caatinga.config.ts, so the dashboard can read the contract and have a wallet
   * sign for the same network. Never JUAZEIRO_RPC_URL, which may carry a provider key.
   */
  rpc?: { url: string; networkPassphrase: string };
  /** Built dashboard (web/dist). When set, non-API GETs are served from it, so one URL hosts both. */
  webDir?: string;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
};

export function startApi(port: number, deps: Deps) {
  const server = createServer((req, res) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
    handle(req, res, deps).catch((err) => {
      log.error("unhandled", { error: err instanceof Error ? err.message : String(err) });
      send(res, 500, { error: "internal_error" });
    });
  });
  server.listen(port, () => log.info(`listening on http://localhost:${port}`));
  return server;
}

async function handle(req: IncomingMessage, res: ServerResponse, d: Deps): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");
  const limit = clamp(Number(url.searchParams.get("limit") ?? 20), 1, 200);
  // HEAD is answered like GET; Node drops the body for HEAD responses on its own.
  const method = req.method === "HEAD" ? "GET" : req.method;

  if (method === "GET" && url.pathname === "/health") {
    const g = d.writes?.guard.snapshot;
    const a = d.registry.current;
    return send(res, 200, {
      status: !g || g.writable ? "ok" : "degraded",
      writes: !g ? "disabled (read-only)" : g.writable ? "enabled" : "paused",
      reads: "enabled",
      guard: g ?? null,
      contract: { name: d.contract, network: d.network, contractId: a.contractId, wasmHash: a.wasmHash, upgradeStrategy: a.upgradeStrategy },
      indexer: { latestLedger: Number(d.store.get("indexer.latestLedger") ?? 0) },
      rpc: d.rpc ?? null,
    });
  }

  if (method === "GET" && url.pathname === "/v1/prices") {
    return send(res, 200, { items: d.store.prices(limit, url.searchParams.get("contractId") ?? undefined) });
  }

  if (method === "GET" && url.pathname === "/v1/prices/latest") {
    const [item] = d.store.prices(1);
    return item ? send(res, 200, item) : send(res, 404, { error: "no_prices_indexed_yet" });
  }

  if (method === "GET" && url.pathname === "/v1/lineage") {
    const counts = d.store.eventCounts();
    return send(res, 200, {
      contract: d.contract,
      network: d.network,
      members: d.registry.lineage().map((m) => ({ ...m, indexedEvents: counts[m.contractId] ?? 0 })),
      // Ledgers the indexer never read because the RPC had dropped them: the series has holes there.
      gaps: d.store.gaps(),
    });
  }

  if (method === "GET" && url.pathname === "/v1/jobs") {
    return send(res, 200, { items: d.store.recentJobs(limit).map(({ tx_xdr: _omit, ...job }) => job) });
  }

  // Manual/agent submission. Idempotency-Key semantics: same key + same body → same job;
  // same key + different body → 409. Rounds go through the scheduler's checks (Relayer.propose).
  if (method === "POST" && url.pathname === "/v1/rounds") {
    if (!d.writes) {
      return send(res, 503, { error: "read_only_mode", message: "This instance runs with JUAZEIRO_READ_ONLY=1 and does not submit rounds." });
    }
    if (!d.apiToken) {
      return send(res, 403, { error: "rounds_api_disabled", message: "Set JUAZEIRO_API_TOKEN to enable manual rounds." });
    }
    if (!bearerMatches(req.headers.authorization, d.apiToken)) {
      return send(res, 401, { error: "unauthorized" });
    }
    const key = req.headers["idempotency-key"];
    if (typeof key !== "string" || !/^[\w:.-]{1,128}$/.test(key)) {
      return send(res, 400, { error: "missing_or_invalid_idempotency_key" });
    }
    let body: { round?: unknown; price?: unknown };
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      return send(res, 400, { error: "invalid_json" });
    }
    const round = Number(body.round);
    const price = typeof body.price === "string" || typeof body.price === "number" ? String(body.price) : "";
    if (!Number.isSafeInteger(round) || round <= 0 || !/^[1-9]\d{0,30}$/.test(price)) {
      return send(res, 400, { error: "round must be a positive integer, price a positive integer string (7 decimals)" });
    }
    const proposal = d.writes.relayer.propose(`api:${key}`, round, BigInt(price));
    if (!proposal.ok) return send(res, 422, { error: "round_rejected", reason: proposal.reason });
    const { job, created, conflict } = proposal;
    if (conflict) return send(res, 409, { error: "idempotency_key_reused_with_different_payload", job: strip(job) });
    return send(res, created ? 202 : 200, { replayed: !created, job: strip(job) });
  }

  const isApi = url.pathname === "/health" || url.pathname.startsWith("/v1/");
  if (method === "GET" && d.webDir && !isApi) return serveStatic(res, d.webDir, url.pathname);

  send(res, 404, { error: "not_found" });
}

/**
 * Serves a file from the web build. A path without an extension gets its folder's index.html (the site has the
 * landing page at / and the dashboard at /app/), falling back to the root index.html for client-side routing.
 */
async function serveStatic(res: ServerResponse, root: string, pathname: string): Promise<void> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return send(res, 400, { error: "invalid_path" });
  }
  const file = path.resolve(root, "." + decoded);
  // path.resolve collapses "..", so anything that escapes root is refused instead of read.
  if (file !== root && !file.startsWith(root + path.sep)) return send(res, 404, { error: "not_found" });
  const target = path.extname(file)
    ? file
    : await access(path.join(file, "index.html")).then(
        () => path.join(file, "index.html"),
        () => path.join(root, "index.html"),
      );
  try {
    const body = await readFile(target);
    const immutable = target.includes(`${path.sep}assets${path.sep}`); // Vite fingerprints these
    res.writeHead(200, {
      "content-type": MIME[path.extname(target)] ?? "application/octet-stream",
      "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
    });
    res.end(body);
  } catch {
    send(res, 404, { error: "not_found" });
  }
}

/** Constant-time compare; hashing first makes both sides the same length. */
function bearerMatches(header: string | undefined, token: string): boolean {
  const given = header?.startsWith("Bearer ") ? header.slice(7) : "";
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(given), digest(token));
}

function strip<T extends { tx_xdr?: unknown }>(job: T) {
  const { tx_xdr: _omit, ...rest } = job;
  return rest;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > 10_000) reject(new Error("body too large"));
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
}

function clamp(n: number, min: number, max: number): number {
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : min;
}
