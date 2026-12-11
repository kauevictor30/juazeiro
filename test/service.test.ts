import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
import { startApi } from "../src/api.ts";
import type { ArtifactRegistry } from "../src/artifacts.ts";
import { ChainError, priceEventFilters } from "../src/chain.ts";
import { PriceSanity } from "../src/price-feed.ts";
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
