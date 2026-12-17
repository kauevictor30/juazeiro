# Architecture

Juazeiro is one Node.js process with four loops that share a SQLite file. Caatinga owns
deployment and the artifacts file. Juazeiro owns everything that happens *after* a contract ID is
resolved, which is where Caatinga's documented scope ends.

```
                ctg deploy / ctg upgrade / ctg deploy --upgrade
                                   │ writes
                                   ▼
 caatinga.config.ts        caatinga.artifacts.json  ◀── source of truth for contract IDs
 (rpcUrl, passphrase)       │ fs.watch + 10s poll
        │ loadConfig()      │ readArtifacts() (schema-validated, last-good wins)
        ▼                   ▼
 ┌──────────────────────────────────────────────────────────────────────┐
 │                         Juazeiro process                             │
 │                                                                      │
 │  ArtifactRegistry ──"change"──▶ UpgradeGuard ◀── every 3s ──┐        │
 │   current entry                 ledger wasmHash             │        │
 │   lineage()                     == artifact wasmHash ?      │        │
 │      │                               │ writable?            │        │
 │      │                               ▼                      │        │
 │      │        price feed ──▶ Relayer (1s tick) ──────────── RPC ◀────┤
 │      │                       queued→signed→sent→confirmed           │
 │      │                               │                              │
 │      └──── ids ────▶ Indexer (5s) ── getEvents(all lineage ids) ────┤
 │                              │                                      │
 │                              ▼                                      │
 │                     SQLite: jobs · events · kv(cursor)              │
 │                              ▲                                      │
 │                     HTTP API :8790 (reads + POST /v1/rounds)        │
 └──────────────────────────────────────────────────────────────────────┘
```

## Modules

| File | Responsibility |
| --- | --- |
| `src/main.ts` | Wiring and graceful shutdown. Reads the network from `caatinga.config.ts` via `loadConfig`. |
| `src/artifacts.ts` | `ArtifactRegistry`: load, validate, hot-reload, emit `change`, build the lineage. |
| `src/guard.ts` | `UpgradeGuard`: compares the on-chain WASM hash with the artifact hash and gates writes. |
| `src/relayer.ts` | Schedules rounds, runs the job state machine, recovers after crashes. |
| `src/indexer.ts` | Cursor-based event ingestion across all lineage contract IDs. |
| `src/chain.ts` | Every Stellar RPC call, plus error classification (`retryable` / `stale-round` / `permanent`). |
| `src/store.ts` | SQLite schema and idempotent writes (`ON CONFLICT DO NOTHING`). |
| `src/retry.ts` | Exponential backoff with full jitter; retries only `retryable` errors. |
| `src/signer.ts` | Loads the relayer key from a secret manager env var or a Stellar CLI identity. |
| `src/api.ts` | HTTP API (`node:http`, no framework). |
| `contracts/oracle` | Soroban contract. The `v2` cargo feature changes the event payload. |

## Flows

### Contract lifecycle

| Event | What Caatinga writes | What Juazeiro does |
| --- | --- | --- |
| `ctg deploy` | `contractId`, `wasmHash`, `resolvedDeployArgs` | Loads the entry at boot. |
| `ctg upgrade` (in-place) | Same `contractId`, new `wasmHash`, `upgradeStrategy: "in-place"`, a `history[]` entry | The ledger hash changes first → **guard pauses writes**. Then the artifacts change → registry swaps → guard re-checks → **writes resume**. Measured window: about 1 s. |
| `ctg deploy --upgrade` (redeploy) | New `contractId`, old one moved to `history[]` with `upgradeType: "new-contract"` | The registry swaps the ID and the relayer writes to the new contract on its next job. The indexer sees a new lineage, resets its cursor and backfills, so the series has no gap. |
| Broken artifacts file | n/a | `readArtifacts` throws `CAATINGA_ARTIFACT_INVALID`. The registry logs it and **keeps the last valid snapshot**. |

### Write path (one round)

```
scheduleRound ── round = unix seconds at the slot start, key = "round:<round>"
   │  propose(): round window + deviation check (POST /v1/rounds takes the same path)
   │  INSERT ... ON CONFLICT DO NOTHING            ← idempotency layer 1
   ├─ queued longer than JUAZEIRO_MAX_JOB_AGE_MS → "expired" (missed round, never backfilled)
   ▼
queued ── guard.snapshot.writable && guard.check() (live re-check)
   │  simulate (prepareTransaction) + sign
   │    ├─ StaleRound + ledger holds this round and price → "already-applied"  ← layer 3 (contract)
   │    ├─ StaleRound + anything else on the ledger → "failed" (another writer got ahead)
   │    └─ Paused → stays queued until unpause or expiry
   ▼
signed ── tx_hash + tx_xdr persisted BEFORE network I/O  ← layer 2
   │  sendTransaction (retry: 503, TRY_AGAIN_LATER, txBadSeq)
   ▼
sent ── poll getTransaction
   ├─ SUCCESS   → confirmed
   ├─ FAILED    → back to queued (re-simulation classifies it)
   └─ NOT_FOUND → stays "sent"; reconcile() next tick
```

`reconcile()` handles jobs found in `signed`/`sent` after a restart. If the hash is on-chain, the job is
done. If not, and the tx has not expired, it resends the stored envelope (same hash, so the network
dedupes it). If it has expired, it rebuilds from `queued`. Before a resend it asks the guard: while writes are
paused it waits, and if the envelope's contract or WASM (read from its footprint) differs from the ledger, an
upgrade or redeploy landed after signing, so it rebuilds instead of sending a tx that would fail on-chain.

Open jobs are processed strictly in round order, and a pass stops at the first job that is still open. The contract
rejects `round <= last_round`, so a later round overtaking a re-queued one would leave a gap in the series.
Both rules came out of [`scripts/upgrade-window-fault.sh`](../scripts/upgrade-window-fault.sh); see the
[README](../README.md#fault-injection-inside-the-upgrade-window).

## Contract read interface (SEP-40)

The oracle implements the read side of [SEP-40](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0040.md).

| Function | Returns |
| --- | --- |
| `base()` | `Other("USD")` |
| `assets()` | `[Other("XLM")]` |
| `decimals()` | `7`, written by the constructor and never changed |
| `resolution()` | `300` seconds, written by the constructor and never changed |
| `lastprice(asset)` | `Some({ price, timestamp })`, or `None` before the first round |
| `price(asset, t)` | The newest round at or before `t`, if it was less than `resolution` old at `t`; `None` before the kept history, in a longer gap, or for a future `t` |
| `prices(asset, n)` | Up to `n` rounds, newest first; `None` when there is none |

`timestamp` is the round, the unix time the price was observed at. The contract keeps the last **64 rounds**
(`HISTORY_LEN`), so `price` and `prices` reach back 5h20m when rounds land once per `resolution`, less when they land
more often. Any other asset gets `None`. `latest()` and `last_round()` stay for the relayer and the indexer.

**`resolution` and the relayer.** The relayer reads the price every `JUAZEIRO_ROUND_MS` (30 s) but publishes only
when it moved more than `JUAZEIRO_PUBLISH_DEVIATION_PCT` (0.5%) since the last published round, or when
`JUAZEIRO_HEARTBEAT_MS` (240 s) passed. `resolution` is the promise built on that: while the service is healthy a new
round lands at least every `heartbeat + round` = 270 s, inside the 300 s resolution, so `price(asset, t)` has an answer
for every recent `t`. The relayer refuses to start when `heartbeat + round` exceeds the resolution. When it cannot
publish (feed down, writes paused), `price` returns `None` for the gap instead of a stale value.

**Correcting a wrong price.** `correct_last_price(round, price)` lets the admin replace the price of the latest round
when the relayer published a wrong one. It is refused for any other round (`NotLastRound`), for a non-positive price,
and once the round is more than `MAX_AGE_SECS` (300 s) old (`ObservationTooOld`): past that, consumers have already
acted on it and a new round is the fix. It works while paused, so the emergency path is pause → correct → resume. It
updates `latest`, `lastprice` and the round in the history, and emits `PriceCorrected { round, old_price, new_price }`
(topics `("price_corrected", round)`), which the indexer applies to its copy, keeping the original in `corrected_from`.

An instance upgraded in place from a version without history starts its history from its last round, and reports the
default `decimals` and `resolution`.

### Storage TTL

All state, price history included, lives in instance storage, so one extension keeps everything alive. `submit`, the
constructor and every admin call (`set_relayer`, `pause`, `unpause`, `propose_admin`, `accept_admin`, `upgrade`) run
`extend_ttl(7 days, 30 days)`:

| Value | Ledgers | Days (at ~5 s per ledger) |
| --- | --- | --- |
| Threshold: extend when less than this is left | 120 960 | 7 |
| Extend to | 518 400 | 30 |

A paused feed stops calling `submit`, but pausing extends the TTL, so the contract stays live for 30 days with no call
at all (`state_survives_a_long_pause` in the contract tests). Past that, the instance is archived, not deleted, and the
next transaction that touches it restores it.

## Design decisions

| Decision | Why | Alternative rejected |
| --- | --- | --- |
| Compare **WASM hashes**, not version numbers | The hash is ledger truth and is already in the artifacts. Nothing has to be added to the contract. | Calling `version()`: needs contract cooperation and costs a simulation. |
| Guard is **fail-closed** | A wrong price costs more than a skipped round. | Fail-open: keeps writing while blind. |
| One worker, sequential jobs | A single signer account has a single sequence number. Parallel sends would fight over it. | Channel accounts: more throughput, not needed at 30 s rounds. |
| SQLite (`node:sqlite`) | Built into Node 22, transactional, no extra service to run. | Postgres/Redis: more infrastructure for a single-process service. |
| `@stellar/stellar-sdk` directly for writes | `@caatinga/client` explicitly excludes backend signing. | Shelling out to `ctg invoke`: slow, and the key would sit in a subprocess. |
| Never invent a price | When the feed fails, the round is skipped and logged. | Reusing the last price: hides an outage from consumers. |

## Known limits

- One contract per process (`JUAZEIRO_CONTRACT`). Run several processes for several contracts.
- RPC `getEvents` accepts at most 5 contract IDs per filter and 5 filters per request, so the indexer splits the lineage into chunks of 5 (`priceEventFilters` in `src/chain.ts`). Past 25 IDs it fails loudly instead of dropping contracts.
- Testnet RPC keeps a limited event window, so history older than about `JUAZEIRO_BACKFILL_LEDGERS` ledgers is lost unless the service was running when it happened.
