import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ChainError } from "../src/chain.ts";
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
