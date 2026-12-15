import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
import {
  Account,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  xdr,
  type Transaction,
} from "@stellar/stellar-sdk";
import { startApi } from "../src/api.ts";
import type { ArtifactRegistry } from "../src/artifacts.ts";
import { ChainError, envelopeWasmHash, priceEventFilters, type Chain } from "../src/chain.ts";
import type { UpgradeGuard } from "../src/guard.ts";
import { PriceSanity, type PriceFeed } from "../src/price-feed.ts";
import { Relayer } from "../src/relayer.ts";
import { withRetry } from "../src/retry.ts";
import { Store } from "../src/store.ts";

const tmpDb = () => path.join(mkdtempSync(path.join(tmpdir(), "juazeiro-")), "t.db");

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
    roundMs: 10_000,
    maxDeviationPct: 10,
    faultCrashAfterSign: false,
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
    roundMs: 10_000,
    maxDeviationPct: 10,
    faultCrashAfterSign: false,
  });
  relayer["lastRound"] = Number.MAX_SAFE_INTEGER; // no scheduling: only the two jobs below

  // Round 1 was signed for the old WASM; round 2 was queued while the upgrade happened.
  store.enqueue("round:1", 1, 100n);
  store.update("round:1", {
    status: "signed",
    contract_id: "C1",
    tx_hash: Buffer.from(stale.hash()).toString("hex"),
    tx_xdr: stale.toXDR(),
    tx_max_time: Math.floor(Date.now() / 1000) + 60,
  });
  store.enqueue("round:2", 2, 101n);

  await relayer["tick"](); // round 1 is rebuilt (re-queued): round 2 must wait
  assert.deepEqual(built, []);
  await relayer["tick"](); // round 1 goes first, then round 2
  assert.deepEqual(built, [1, 2]);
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
  const server = startApi(0, { store: new Store(tmpDb()), registry, contract: "oracle", network: "testnet" });
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  try {
    const health = await (await fetch(`${base}/health`)).json();
    assert.equal(health.status, "ok");
    assert.equal(health.writes, "disabled (read-only)");
    assert.equal(health.guard, null);

    const round = await fetch(`${base}/v1/rounds`, {
      method: "POST",
      headers: { "idempotency-key": "k1", "content-type": "application/json" },
      body: JSON.stringify({ round: 1, price: "1000000" }),
    });
    assert.equal(round.status, 503);
    assert.equal((await round.json()).error, "read_only_mode");

    assert.equal((await fetch(`${base}/v1/lineage`)).status, 200);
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

    assert.equal((await fetch(`${base}/some/client/route`)).status, 200); // falls back to index.html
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
