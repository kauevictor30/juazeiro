import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { mock, test } from "node:test";
import type { AddressInfo } from "node:net";
import {
  Account,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  nativeToScVal,
  xdr,
  type Transaction,
} from "@stellar/stellar-sdk";
import { startApi } from "../src/api.ts";
import type { ArtifactRegistry } from "../src/artifacts.ts";
import { asLedgerRangeError, ChainError, LedgerRangeError, decodeCorrection, decodePriceData, envelopeWasmHash, priceEventFilters, type Chain } from "../src/chain.ts";
import { UpgradeGuard } from "../src/guard.ts";
import { cursorLedger, Indexer } from "../src/indexer.ts";
import { median, PriceSanity, type PriceFeed } from "../src/price-feed.ts";
import { RESOLUTION_SECS, Relayer } from "../src/relayer.ts";
import { withRetry } from "../src/retry.ts";
import { Store } from "../src/store.ts";

const tmpDb = () => path.join(mkdtempSync(path.join(tmpdir(), "juazeiro-")), "t.db");
const OPTS = {
  roundMs: 10_000,
  maxDeviationPct: 10,
  publishDeviationPct: 0.5,
  heartbeatMs: 240_000,
  maxJobAgeMs: 120_000,
  faultCrashAfterSign: false,
};
const nowS = () => Math.floor(Date.now() / 1000);

test("retry: transient errors are retried until success", async () => {
  let calls = 0;
  const value = await withRetry(
    async () => {
      if (++calls < 3) throw new Error("503");
      return "ok";
    },
    { baseMs: 1 }
  );
  assert.equal(value, "ok");
  assert.equal(calls, 3);
});

test("retry: permanent and stale-round errors are not retried", async () => {
  for (const kind of ["permanent", "stale-round"] as const) {
    let calls = 0;
    await assert.rejects(
      withRetry(
        async () => {
          calls++;
          throw new ChainError("nope", kind);
        },
        { baseMs: 1 }
      )
    );
    assert.equal(calls, 1, kind);
  }
});

test("store: same idempotency key never creates a second job", () => {
  const store = new Store(tmpDb());
  const first = store.enqueue("round:1", 1, 100n);
  const again = store.enqueue("round:1", 1, 100n);
  const clash = store.enqueue("round:1", 1, 999n);
  assert.equal(first.created, true);
  assert.equal(again.created, false);
  assert.equal(again.conflict, false);
  assert.equal(clash.conflict, true);
  assert.equal(store.openJobs().length, 1);
});

test("store: signed jobs survive a restart (write-ahead recovery)", () => {
  const file = tmpDb();
  const before = new Store(file);
  before.enqueue("round:7", 7, 100n);
  before.update("round:7", { status: "signed", tx_hash: "abc", tx_xdr: "AAAA" });
  const after = new Store(file); // simulated process restart
  const [job] = after.openJobs();
  assert.equal(job?.status, "signed");
  assert.equal(job?.tx_hash, "abc");
});

test("store: re-indexing the same events is a no-op", () => {
  const store = new Store(tmpDb());
  const event = {
    id: "1-0",
    contractId: "C1",
    ledger: 1,
    ledgerClosedAt: "2026-12-09T00:00:00Z",
    txHash: "h",
    round: 1,
    price: 5n,
    payloadVersion: 1 as const,
  };
  assert.equal(store.saveEvents([event]), 1);
  assert.equal(store.saveEvents([event]), 0);
});

test("chain: a lineage longer than 5 ids is split into filters, none dropped", () => {
  const ids = Array.from({ length: 12 }, (_, i) => `C${i}`);
  const filters = priceEventFilters(ids);
  assert.deepEqual(
    filters.map((f) => f.contractIds),
    [ids.slice(0, 5), ids.slice(5, 10), ids.slice(10)]
  );
  assert.throws(() => priceEventFilters(Array.from({ length: 26 }, (_, i) => `C${i}`)), ChainError);
});

test("chain: v1, v2 and v3 price events decode into one series", () => {
  const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
  const u64 = (n: bigint) => nativeToScVal(n, { type: "u64" });
  const v1 = i128(1_000n);
  const v2 = xdr.ScVal.scvVec([i128(1_100n), u64(1_800_000_030n)]);
  // #[contractevent] data_format = "map": symbol keys, sorted.
  const v3 = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("ledger_timestamp"), val: u64(1_800_000_060n) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("price"), val: i128(1_200n) }),
  ]);
  assert.deepEqual(decodePriceData(v1), { price: 1_000n, payloadVersion: 1 });
  assert.deepEqual(decodePriceData(v2), { price: 1_100n, emittedAt: 1_800_000_030, payloadVersion: 2 });
  assert.deepEqual(decodePriceData(v3), { price: 1_200n, emittedAt: 1_800_000_060, payloadVersion: 3 });
});

/** A signed Soroban envelope whose footprint names `wasmHex` as the contract code. */
function signedEnvelope(signer: Keypair, wasmHex: string): Transaction {
  const codeKey = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(wasmHex, "hex") }));
  const tx = new TransactionBuilder(new Account(signer.publicKey(), "1"), { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.bumpSequence({ bumpTo: "2" }))
    .setSorobanData(new SorobanDataBuilder().setReadOnly([codeKey]).build())
    .setTimeout(60)
    .build();
  tx.sign(signer);
  return tx;
}

test("relayer: an envelope signed before an upgrade is rebuilt, never resent", async () => {
  const signer = Keypair.random();
  const oldWasm = "aa".repeat(32);
  const tx = signedEnvelope(signer, oldWasm);
  assert.equal(envelopeWasmHash(tx), oldWasm);

  const sent: string[] = [];
  const chain = {
    networkPassphrase: Networks.TESTNET,
    status: async () => ({ status: "NOT_FOUND" }),
    send: async (t: Transaction) => {
      sent.push(Buffer.from(t.hash()).toString("hex"));
      throw new ChainError("stop after send", "permanent"); // enough to know it was sent; no retries
    },
  } as unknown as Chain;
  let ledger = { writable: true, contractId: "C1", onChainWasmHash: "bb".repeat(32) };
  const guard = { check: async () => ledger } as unknown as UpgradeGuard;
  const store = new Store(tmpDb());
  const relayer = new Relayer(store, chain, {} as ArtifactRegistry, guard, signer, {} as PriceFeed, {
    ...OPTS,
  });
  const signed = () => {
    store.enqueue("round:9", 9, 100n);
    store.update("round:9", {
      status: "signed",
      contract_id: "C1",
      tx_hash: Buffer.from(tx.hash()).toString("hex"),
      tx_xdr: tx.toXDR(),
      tx_max_time: Math.floor(Date.now() / 1000) + 60,
    });
    return store.job("round:9")!;
  };

  // Ledger now runs another WASM: drop the envelope and re-simulate, nothing is sent.
  await relayer["process"](signed());
  assert.deepEqual(sent, []);
  assert.equal(store.job("round:9")?.status, "queued");
  assert.equal(store.job("round:9")?.tx_hash, null);

  // Guard closed (upgrade window, RPC down): keep the envelope, send nothing.
  ledger = { ...ledger, writable: false };
  await relayer["process"](signed());
  assert.deepEqual(sent, []);
  assert.equal(store.job("round:9")?.status, "signed");

  // Same contract and WASM: resend the SAME envelope (same hash, the network dedupes).
  ledger = { writable: true, contractId: "C1", onChainWasmHash: oldWasm };
  await relayer["process"](signed());
  assert.deepEqual(sent, [Buffer.from(tx.hash()).toString("hex")]);
});

test("relayer: a rebuilt round is not overtaken by the next one", async () => {
  const signer = Keypair.random();
  const stale = signedEnvelope(signer, "aa".repeat(32));
  const built: number[] = [];
  const chain = {
    networkPassphrase: Networks.TESTNET,
    status: async () => ({ status: "NOT_FOUND" }),
    buildSubmit: async (_id: string, _signer: Keypair, round: number) => {
      built.push(round);
      throw new ChainError("stop after build", "permanent"); // enough to see the order
    },
  } as unknown as Chain;
  const ledger = { writable: true, contractId: "C1", onChainWasmHash: "bb".repeat(32) };
  const guard = { check: async () => ledger, snapshot: ledger } as unknown as UpgradeGuard;
  const registry = { current: { contractId: "C1" } } as unknown as ArtifactRegistry;
  const store = new Store(tmpDb());
  const relayer = new Relayer(store, chain, registry, guard, signer, {} as PriceFeed, {
    ...OPTS,
  });
  relayer["lastRound"] = Number.MAX_SAFE_INTEGER; // no scheduling: only the two jobs below

  // Round t1 was signed for the old WASM; round t2 was queued while the upgrade happened.
  const t1 = nowS() - 20;
  const t2 = nowS() - 10;
  store.enqueue("round:1", t1, 100n);
  store.update("round:1", {
    status: "signed",
    contract_id: "C1",
    tx_hash: Buffer.from(stale.hash()).toString("hex"),
    tx_xdr: stale.toXDR(),
    tx_max_time: Math.floor(Date.now() / 1000) + 60,
  });
  store.enqueue("round:2", t2, 101n);

  await relayer["tick"](); // round 1 is rebuilt (re-queued): round 2 must wait
  assert.deepEqual(built, []);
  await relayer["tick"](); // round 1 goes first, then round 2
  assert.deepEqual(built, [t1, t2]);
});

test("price sanity: a one-off outlier is held back, a confirmed move goes through", () => {
  const sanity = new PriceSanity(10);
  assert.equal(sanity.check(3_000_000n).ok, true); // first reading: no reference yet
  assert.equal(sanity.check(3_200_000n).ok, true); // +6.7%: inside the band
  assert.equal(sanity.check(9_000_000n).ok, false); // spike: held back
  assert.equal(sanity.check(3_150_000n).ok, true); // back to normal: spike dropped
  assert.equal(sanity.check(4_000_000n).ok, false); // +27%: held back
  assert.equal(sanity.check(4_050_000n).ok, true); // confirmed by the next reading
  assert.equal(sanity.check(4_100_000n).ok, true); // new reference is the confirmed price
});

test("api: read-only mode serves reads and refuses rounds with 503", async () => {
  const registry = {
    current: { contractId: "CTEST", wasmHash: "abc", upgradeStrategy: "in-place" },
    lineage: () => [],
  } as unknown as ArtifactRegistry;
  const rpc = { url: "https://soroban-testnet.stellar.org", networkPassphrase: Networks.TESTNET };
  const server = startApi(0, { store: new Store(tmpDb()), registry, contract: "oracle", network: "testnet", rpc });
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  try {
    const health = await (await fetch(`${base}/health`)).json();
    assert.equal(health.status, "ok");
    assert.deepEqual(health.rpc, rpc); // the dashboard's wallet signs for this network
    assert.equal(health.writes, "disabled (read-only)");
    assert.equal(health.guard, null);

    const round = await fetch(`${base}/v1/rounds`, {
      method: "POST",
      headers: { "idempotency-key": "k1", "content-type": "application/json" },
      body: JSON.stringify({ round: 1, price: "1000000" }),
    });
    assert.equal(round.status, 503);
    assert.equal((await round.json()).error, "read_only_mode");

    const lineage = await (await fetch(`${base}/v1/lineage`)).json();
    assert.deepEqual(lineage.gaps, []);
  } finally {
    server.close();
  }
});

test("api: serves the dashboard build without shadowing the API or escaping webDir", async () => {
  const outer = mkdtempSync(path.join(tmpdir(), "juazeiro-web-"));
  const webDir = path.join(outer, "dist");
  mkdirSync(webDir);
  writeFileSync(path.join(webDir, "index.html"), "<!doctype html><title>dash</title>");
  writeFileSync(path.join(outer, "secret.txt"), "do not serve"); // sibling of webDir, must stay unreachable
  const registry = {
    current: { contractId: "CTEST", wasmHash: "abc", upgradeStrategy: "in-place" },
    lineage: () => [],
  } as unknown as ArtifactRegistry;
  const server = startApi(0, { store: new Store(tmpDb()), registry, contract: "oracle", network: "testnet", webDir });
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  try {
    const root = await fetch(`${base}/`);
    assert.equal(root.status, 200);
    assert.match(root.headers.get("content-type") ?? "", /text\/html/);
    assert.match(await root.text(), /dash/);
    assert.match(root.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
    assert.equal(root.headers.get("x-content-type-options"), "nosniff");
    assert.equal(root.headers.get("x-frame-options"), "DENY");
    assert.match((await fetch(`${base}/health`)).headers.get("strict-transport-security") ?? "", /max-age=/);

    assert.equal((await fetch(`${base}/some/client/route`)).status, 200); // falls back to index.html
    const head = await fetch(`${base}/`, { method: "HEAD" }); // scanners and link checkers probe with HEAD
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
    assert.equal((await fetch(`${base}/health`, { method: "HEAD" })).status, 200);
    assert.equal((await fetch(`${base}/missing.js`)).status, 404);
    assert.equal((await fetch(`${base}/v1/unknown`)).status, 404); // API 404s stay JSON
    assert.equal((await (await fetch(`${base}/health`)).json()).status, "ok");

    // fetch() normalizes "../", so send encoded dots the way a raw client would.
    const escape = await fetch(`${base}/%2e%2e/secret.txt`);
    assert.equal(escape.status, 404);
    assert.doesNotMatch(await escape.text(), /do not serve/);
    assert.equal((await fetch(`${base}/%E0%A4%A`)).status, 400);
  } finally {
    server.close();
  }
});

/** Relayer whose chain only answers contract reads; anything else is a test bug. */
function relayerWith(store: Store, reads: Record<string, unknown> = {}, build?: Chain["buildSubmit"]) {
  const chain = {
    networkPassphrase: Networks.TESTNET,
    read: async (_id: string, method: string) => reads[method],
    buildSubmit: build ?? (async () => assert.fail("buildSubmit should not be called")),
  } as unknown as Chain;
  const ledger = { writable: true, contractId: "C1" };
  const guard = { check: async () => ledger, snapshot: ledger } as unknown as UpgradeGuard;
  const registry = { current: { contractId: "C1" } } as unknown as ArtifactRegistry;
  const relayer = new Relayer(store, chain, registry, guard, Keypair.random(), {} as PriceFeed, OPTS);
  relayer["lastRound"] = Number.MAX_SAFE_INTEGER; // no scheduling
  return relayer;
}

test("relayer: rounds outside the contract window are refused before queueing", () => {
  const store = new Store(tmpDb());
  const relayer = relayerWith(store);
  assert.equal(relayer.propose("a", Number.MAX_SAFE_INTEGER, 100n).ok, false); // would freeze the feed
  assert.equal(relayer.propose("b", nowS() - 6 * 3600, 100n).ok, false); // 6 hours old
  assert.equal(relayer.propose("c", nowS(), 100n).ok, true);
  assert.equal(store.openJobs().length, 1);
});

test("relayer: queued jobs past the max age expire instead of landing late", async () => {
  const store = new Store(tmpDb());
  const built: number[] = [];
  const relayer = relayerWith(store, {}, async (_id, _s, round) => {
    built.push(round);
    throw new ChainError("stop after build", "permanent");
  });
  const old = nowS() - 6 * 3600;
  store.enqueue("round:old", old, 100n); // queued while writes were paused
  store.enqueue("round:new", nowS(), 100n);
  await relayer["tick"]();
  assert.equal(store.job("round:old")?.status, "expired");
  assert.deepEqual(built, [store.job("round:new")!.round]);
});

test("relayer: StaleRound is 'already applied' only when the ledger holds that round and price", async () => {
  const stale = async () => {
    throw new ChainError("Error(Contract, #1)", "stale-round");
  };
  const t = nowS();

  const ok = new Store(tmpDb());
  ok.enqueue("round:t", t, 100n);
  await relayerWith(ok, { last_round: BigInt(t), latest: 100n }, stale)["tick"]();
  assert.equal(ok.job("round:t")?.status, "already-applied");

  // A far-future round already on-chain (the feed is frozen): must fail loudly, not look done.
  const frozen = new Store(tmpDb());
  frozen.enqueue("round:t", t, 100n);
  await relayerWith(frozen, { last_round: 18446744073709551615n, latest: 999n }, stale)["tick"]();
  assert.equal(frozen.job("round:t")?.status, "failed");
  assert.match(frozen.job("round:t")?.last_error ?? "", /contract holds round/);
});

test("relayer: a paused contract holds the job without spending attempts", async () => {
  const store = new Store(tmpDb());
  store.enqueue("round:t", nowS(), 100n);
  const relayer = relayerWith(store, {}, async () => {
    throw new ChainError("Error(Contract, #5)", "paused");
  });
  await relayer["tick"]();
  await relayer["tick"]();
  const job = store.job("round:t")!;
  assert.equal(job.status, "queued");
  assert.equal(job.attempts, 0);
});

test("relayer: the deviation check survives a restart", () => {
  const store = new Store(tmpDb());
  store.enqueue("round:t", nowS() - 30, 3_000_000n);
  store.update("round:t", { status: "confirmed" });
  const restarted = relayerWith(store); // fresh process, empty memory
  assert.equal(restarted.propose("spike", nowS(), 300_000_000n).ok, false); // 100x the last price
});

test("guard: the relayer is read from the contract, so set_relayer needs no new artifacts", async () => {
  const signer = Keypair.random();
  const registry = {
    current: { contractId: "C1", wasmHash: "aa", resolvedDeployArgs: { relayer: "GOLDKEY" } },
  } as unknown as ArtifactRegistry;
  let onChainRelayer = signer.publicKey();
  const chain = { wasmHash: async () => "aa", read: async () => onChainRelayer } as unknown as Chain;
  const guard = new UpgradeGuard(registry, chain, signer.publicKey());
  assert.equal((await guard.check()).writable, true); // artifacts name the old key: ignored
  onChainRelayer = "GOTHERKEY";
  assert.equal((await guard.check()).writable, false);
});

test("api: POST /v1/rounds is closed without a token and runs the scheduler's checks", async () => {
  const store = new Store(tmpDb());
  store.enqueue("round:t", nowS() - 30, 3_000_000n);
  store.update("round:t", { status: "confirmed" });
  const registry = {
    current: { contractId: "CTEST", wasmHash: "abc", upgradeStrategy: "in-place" },
    lineage: () => [],
  } as unknown as ArtifactRegistry;
  const writes = { guard: { snapshot: { writable: true } } as UpgradeGuard, relayer: relayerWith(store) };
  const post = (base: string, body: object, auth?: string) =>
    fetch(`${base}/v1/rounds`, {
      method: "POST",
      headers: { "idempotency-key": `k${Math.random()}`, ...(auth ? { authorization: auth } : {}) },
      body: JSON.stringify(body),
    });

  const closed = startApi(0, { store, registry, writes, contract: "oracle", network: "testnet" });
  const open = startApi(0, { store, registry, writes, apiToken: "s3cret", contract: "oracle", network: "testnet" });
  await Promise.all([closed, open].map((s) => new Promise((r) => s.once("listening", r))));
  const url = (s: typeof open) => `http://localhost:${(s.address() as AddressInfo).port}`;
  try {
    assert.equal((await post(url(closed), { round: nowS(), price: "3000000" }, "Bearer s3cret")).status, 403);
    assert.equal((await post(url(open), { round: nowS(), price: "3000000" })).status, 401);
    assert.equal((await post(url(open), { round: nowS(), price: "3000000" }, "Bearer wrong")).status, 401);

    const frozen = await post(url(open), { round: Number.MAX_SAFE_INTEGER, price: "3000000" }, "Bearer s3cret");
    assert.equal(frozen.status, 422);
    const absurd = await post(url(open), { round: nowS(), price: "300000000000" }, "Bearer s3cret");
    assert.equal(absurd.status, 422);
    assert.equal((await post(url(open), { round: nowS(), price: "3010000" }, "Bearer s3cret")).status, 202);
  } finally {
    closed.close();
    open.close();
  }
});

test("price feed: the median survives one source down or wrong by 100x, not two down", async () => {
  const ok = (name: string, price: bigint): PriceFeed => ({ name, fetchPrice: async () => price });
  const down = (name: string): PriceFeed => ({
    name,
    fetchPrice: async () => {
      throw new Error(`${name} HTTP 503`);
    },
  });

  assert.equal(await median([ok("a", 3_000_000n), ok("b", 3_010_000n), ok("c", 2_990_000n)]).fetchPrice(), 3_000_000n);
  assert.equal(await median([ok("a", 3_000_000n), down("b"), ok("c", 3_020_000n)]).fetchPrice(), 3_010_000n);
  assert.equal(await median([ok("a", 3_000_000n), ok("b", 300_000_000n), ok("c", 3_010_000n)]).fetchPrice(), 3_010_000n);
  await assert.rejects(median([ok("a", 3_000_000n), down("b"), down("c")]).fetchPrice(), /only 1 of 3 price sources/);
});

test("relayer: a flat price publishes only on the heartbeat, a jump publishes at once", async () => {
  const roundMs = 30_000;
  const start = Math.ceil(Date.now() / roundMs) * roundMs;
  mock.timers.enable({ apis: ["Date"], now: start });
  try {
    const store = new Store(tmpDb());
    let price = 3_000_000n;
    const feed: PriceFeed = { name: "test", fetchPrice: async () => price };
    const ledger = { writable: false }; // nothing is sent; only the queue is observed
    const relayer = new Relayer(
      store,
      {} as Chain,
      { current: { contractId: "C1" } } as unknown as ArtifactRegistry,
      { check: async () => ledger, snapshot: ledger } as unknown as UpgradeGuard,
      Keypair.random(),
      feed,
      { ...OPTS, roundMs, maxJobAgeMs: 3_600_000 }
    );
    const queued = () => store.recentJobs(100).map((j) => (j.round * 1000 - start) / 1000).reverse();
    const at = async (secs: number) => {
      mock.timers.setTime(start + secs * 1000);
      await relayer["scheduleRound"]();
    };

    for (let t = 0; t <= 240; t += 30) await at(t); // flat for 4 minutes
    assert.deepEqual(queued(), [0, 240]); // first round, then only the heartbeat

    price = 3_030_000n; // +1%, over the 0.5% publish deviation
    await at(270);
    price = 3_031_000n; // +0.03%: below it
    await at(300);
    assert.deepEqual(queued(), [0, 240, 270]);
  } finally {
    mock.timers.reset();
  }
});

test("relayer: a heartbeat longer than the contract resolution is refused at startup", () => {
  const make = (heartbeatMs: number) =>
    new Relayer(new Store(tmpDb()), {} as Chain, {} as ArtifactRegistry, {} as UpgradeGuard, Keypair.random(), {} as PriceFeed, {
      ...OPTS,
      roundMs: 30_000,
      heartbeatMs,
    });
  assert.doesNotThrow(() => make(RESOLUTION_SECS * 1000 - 30_000));
  assert.throws(() => make(RESOLUTION_SECS * 1000), /contract resolution/);
});

/** Seeded PRNG (mulberry32): generated cases, but a failure reproduces with the same seed. */
function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("property: propose accepts a round only inside the contract window, and a replay never adds a job", () => {
  const random = rng(17);
  const now = 1_800_000_000_000;
  mock.timers.enable({ apis: ["Date"], now });
  try {
    for (let i = 0; i < 300; i++) {
      const offset = Math.round((random() - 0.5) * 2 * 3_600); // ±1 h around now
      const round = random() < 0.05 ? Number.MAX_SAFE_INTEGER : now / 1000 + offset;
      const price = BigInt(1 + Math.floor(random() * 1e10));
      const store = new Store(":memory:");
      const relayer = relayerWith(store);

      const inWindow = round <= now / 1000 + 30 && round * 1000 >= now - OPTS.maxJobAgeMs;
      const first = relayer.propose("k", round, price);
      assert.equal(first.ok, inWindow, `round offset ${offset}s`);
      if (!first.ok) {
        assert.equal(store.openJobs().length, 0);
        continue;
      }
      const replay = relayer.propose("k", round, price + 1n);
      assert.ok(replay.ok && !replay.created && replay.conflict);
      assert.equal(store.openJobs().length, 1);
    }
  } finally {
    mock.timers.reset();
  }
});

test("property: a price outside the deviation band is held until a reading confirms it", () => {
  const random = rng(42);
  const pct = 10;
  for (let i = 0; i < 1_000; i++) {
    const last = BigInt(1_000 + Math.floor(random() * 1e10));
    const move = (random() - 0.5) * 0.6; // up to ±30%
    const price = last + BigInt(Math.round(Number(last) * move));
    const sanity = new PriceSanity(pct, last);

    const diff = price > last ? price - last : last - price;
    const within = Number(diff) * 100 <= Number(last) * pct;
    assert.equal(sanity.check(price).ok, within, `last ${last}, price ${price}`);
    if (!within) {
      const confirm = price + BigInt(Math.round(Number(price) * (random() - 0.5) * 0.1)); // within ±5% of it
      assert.equal(sanity.check(confirm).ok, true, `confirm ${confirm} after ${price}`);
    }
  }
});

test("store: an admin correction rewrites the indexed price and keeps the original", () => {
  const store = new Store(tmpDb());
  const event = {
    id: "1-0",
    contractId: "C1",
    ledger: 1,
    ledgerClosedAt: "2026-12-17T00:00:00Z",
    txHash: "h",
    round: 1_797_500_000,
    price: 9_990_000n,
    payloadVersion: 3 as const,
  };
  store.saveEvents([event]);
  // #[contractevent] PriceCorrected: data is a map with sorted symbol keys.
  const data = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("new_price"), val: nativeToScVal(1_200_000n, { type: "i128" }) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("old_price"), val: nativeToScVal(9_990_000n, { type: "i128" }) }),
  ]);
  const correction = { id: "2-0", contractId: "C1", ledger: 2, round: event.round, ...decodeCorrection(data) };
  assert.deepEqual([correction.oldPrice, correction.newPrice], [9_990_000n, 1_200_000n]);

  assert.equal(store.applyCorrections([correction]), 1);
  assert.equal(store.applyCorrections([correction]), 0); // re-indexing the same page changes nothing
  const [row] = store.prices(1) as { price: string; corrected_from: string | null }[];
  assert.equal(row?.price, "1200000");
  assert.equal(row?.corrected_from, "9990000");
});

test("chain: an RPC 'ledger range' error is recognised, with the oldest ledger, and not retried", async () => {
  // Shape the SDK rejects with: the JSON-RPC error object, as seen on testnet.
  const err = asLedgerRangeError({ code: -32600, message: "startLedger must be within the ledger range: 6178431 - 6299390" });
  assert.equal(err?.oldestLedger, 6_178_431);
  assert.equal(asLedgerRangeError(new Error("503 Service Unavailable")), undefined);

  let calls = 0;
  await assert.rejects(
    withRetry(async () => {
      calls++;
      throw err;
    }, { baseMs: 1 })
  );
  assert.equal(calls, 1);
});

test("indexer: an expired cursor restarts from the oldest ledger the RPC keeps and records the gap", async () => {
  const store = new Store(tmpDb());
  const expired = `${String(1000n << 32n).padStart(19, "0")}-0000000000`;
  assert.equal(cursorLedger(expired), 1000);
  store.set("indexer.cursor", expired);

  const asked: unknown[] = [];
  const chain = {
    priceEvents: async (_ids: string[], from: { cursor: string } | { startLedger: number }) => {
      asked.push(from);
      if ("cursor" in from) throw new LedgerRangeError("startLedger must be within the ledger range: 6178431 - 6299390", 6_178_431);
      const event = { id: "e-1", contractId: "C1", ledger: 6_178_431, ledgerClosedAt: new Date().toISOString(), txHash: "h", round: 1, price: 1n, payloadVersion: 3 as const };
      return { events: [event], corrections: [], fetched: 1, cursor: "fresh-cursor", latestLedger: 6_299_390 };
    },
  } as unknown as Chain;
  const registry = { lineageContractIds: () => ["C1"] } as unknown as ArtifactRegistry;

  await new Indexer(store, chain, registry, 2_000)["tick"]();

  assert.deepEqual(asked, [{ cursor: expired }, { startLedger: 6_178_431 }]); // one try, no retries, then the restart
  assert.deepEqual(store.gaps().map(({ fromLedger, toLedger }) => [fromLedger, toLedger]), [[1000, 6_178_430]]);
  assert.equal(store.get("indexer.cursor"), "fresh-cursor");
  assert.equal(store.prices(10).length, 1);
});
