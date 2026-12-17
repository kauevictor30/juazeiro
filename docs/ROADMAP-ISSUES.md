# Mainnet roadmap: issue drafts (2026-12-16 → 2026-12-20)

Drafts for the work left from the mainnet review, four per day. Each day has a milestone; the order inside a day
is the order to work in. Already done (not listed): bounded round, observation timestamp, job expiry, closed
`POST /v1/rounds`, `set_relayer`/`pause`/two-step admin, production install booting in CI.

| Day | Theme | Issues |
| --- | --- | --- |
| 2026-12-16 | Contract interface (finish phase 1) | 1–4 |
| 2026-12-17 | Trustworthy data | 5–8 |
| 2026-12-18 | Relayer resilience | 9–12 |
| 2026-12-19 | Production operations | 13–16 |
| 2026-12-20 | Mainnet hardening | 17–20 |

---

## 2026-12-16: contract interface

### 1. Adopt the SEP-40 oracle interface

**Labels:** enhancement · **Milestone:** 2026-12-16

`latest()` returns a bare `i128` and `0` when there is no price, so a consumer cannot tell a missing price from a
real one, nor how old it is.

- Add `base`, `assets`, `decimals`, `resolution`, `lastprice(asset)`, `price(asset, timestamp)` and
  `prices(asset, records)` following [SEP-40](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0040.md).
- Return `Option<PriceData { price, timestamp }>`; `None` when nothing was published.
- Keep a bounded history of rounds for `price`/`prices` (decide the size and document it).
- `decimals` and `resolution` are fixed at construction and never change afterwards.
- Keep `latest()`/`last_round()` until the relayer and indexer stop using them.

**Done when:** contract tests cover every SEP-40 function, including the empty feed and a timestamp with no round.

### 2. Move the price event to `#[contractevent]`

**Labels:** enhancement · **Milestone:** 2026-12-16

`env.events().publish` is deprecated and is the last event not declared with `#[contractevent]`.

- Declare the price event as a `#[contractevent]` struct carrying round, price and observation timestamp.
- Teach `src/indexer.ts` the new layout as payload version 3; v1 and v2 events must still decode.
- Update the indexer tests and `docs/API.md` (`payload_version`).

**Done when:** an in-place upgrade from v2 keeps one continuous series in `/v1/prices`, with no deprecation warning in the build.

### 3. Storage TTL beyond `submit`

**Labels:** enhancement · **Milestone:** 2026-12-16

Only `submit` extends the instance TTL (`extend_ttl(50_000, 100_000)`), and nothing tests it. A paused feed stops
calling `submit`, so the contract can expire while paused.

- Extend the instance TTL on admin calls too, and explain the thresholds (in ledgers and in days).
- Extend the TTL of the price history entries added in #1.
- Test that the data survives a long pause after advancing the ledger.

**Done when:** the TTL test passes and the thresholds are in `docs/ARCHITECTURE.md`.

### 4. Contract upgrade test that keeps state

**Labels:** enhancement · **Milestone:** 2026-12-16

The in-place v1 → v2 upgrade is proven only on testnet.

- In a contract test, register the v1 WASM, submit rounds, call `upgrade` with the v2 WASM and check that
  `admin`, `relayer`, `paused`, `last_round` and `latest` are unchanged.
- Check that only the admin can call `upgrade`.

**Done when:** the test runs in `npm test` with no network.

---

## 2026-12-17: trustworthy data

### 5. Median of at least three price sources

**Labels:** enhancement · **Milestone:** 2026-12-17

The whole feed depends on CoinGecko, and its own second reading "confirms" a spike.

- Add at least two more independent sources next to `coingecko()` in `src/price-feed.ts`.
- Publish the median; skip the round when fewer than two sources are valid.
- Log which sources answered and the spread between them.

**Done when:** tests cover one source down, one source wrong by 100× and two sources down.

### 6. Publish on deviation or heartbeat

**Labels:** enhancement · **Milestone:** 2026-12-17

Publishing every 30 s costs fees and RPC calls even when the price does not move.

- Publish when the price moves more than `JUAZEIRO_PUBLISH_DEVIATION_PCT`, or when `JUAZEIRO_HEARTBEAT_MS` passes
  without a publish.
- `resolution` (from #1) must stay a promise consumers can rely on; document how the two relate.

**Done when:** a test shows a flat price publishing only on the heartbeat and a jump publishing at once.

### 7. Property tests for the round and price rules

**Labels:** enhancement · **Milestone:** 2026-12-17

The round window and price checks are covered only by hand-picked values.

- Use `proptest` (contract) and generated inputs (service) for: round in the future, round too old, replay,
  non-positive price, deviation limits.
- Keep the max-round case as a named regression test.

**Done when:** the property tests run in CI under a minute.

### 8. Check CoinGecko quota and licence

**Labels:** documentation, question · **Milestone:** 2026-12-17

At 30 s rounds the feed makes about 86,400 calls a month; the free plan includes 10,000. Redistributing the data
on-chain may need its own licence.

- Confirm with each price provider whether publishing on-chain is allowed, and on which plan.
- Record the answer, cost and limits in `docs/SECURITY.md` or a new `docs/DATA_SOURCES.md`.

**Done when:** every source in #5 has a written licence answer.

---

## 2026-12-18: relayer resilience

### 9. Dynamic fees with a cap

**Labels:** enhancement · **Milestone:** 2026-12-18

`src/chain.ts` always offers 100 stroops and retries with the same fee.

- Read `getFeeStats`, start from a percentile and raise the offer on each retry.
- Cap per transaction and per day (env vars); stop and alert when the cap is reached.

**Done when:** tests cover the fee rising across retries and the daily cap stopping writes.

### 10. Two RPC providers with failover

**Labels:** enhancement · **Milestone:** 2026-12-18

There is a single RPC URL, and SDF offers no public mainnet RPC.

- Accept a list of RPC URLs; fail over on transport errors and fall back when the primary recovers.
- The Upgrade Guard must not mix answers from two providers that disagree on the latest ledger.

**Done when:** `npm run flaky-rpc` with one provider down keeps writes enabled through the second.

### 11. Rate limit on `POST /v1/rounds`

**Labels:** enhancement · **Milestone:** 2026-12-18

The route is behind a token now, but a leaked token can still flood the queue.

- Limit requests per token and globally; answer `429` with `Retry-After`.
- Document the limits in `docs/API.md`.

**Done when:** a test shows the 429 and the queue unaffected.

### 12. `/health` fails when the service is unhealthy

**Labels:** enhancement · **Milestone:** 2026-12-18

`/health` answers `200` even when degraded, so a load balancer or uptime check cannot react.

- Answer `503` when the latest indexed price is older than a limit, the indexer is behind, or writes are paused for
  longer than a limit.
- Keep the JSON body, adding the reason.

**Done when:** tests cover each `503` reason, and read-only mode stays `200` while prices are fresh.

---

## 2026-12-19: production operations

### 13. Backend Dockerfile tested in CI

**Labels:** enhancement · **Milestone:** 2026-12-19

The production install boots now, but there is no image.

- Multi-stage `Dockerfile` with `npm ci --omit=dev`, non-root user and the SQLite file on a volume.
- A CI job builds the image and waits for `/health`, like `prod-start`.

**Done when:** `docker run` in read-only mode serves the API and the dashboard.

### 14. Metrics and alerts

**Labels:** enhancement · **Milestone:** 2026-12-19

There are logs, but no metrics or alerts.

- Expose `/metrics` (Prometheus format): price age, last confirmed round, job states, retries, relayer balance,
  guard state.
- Ship example alert rules: stale price, low balance, repeated failures, writes paused too long, unrecognised WASM.

**Done when:** the alert rules are in the repo and each one is triggered once in a test or on testnet.

### 15. SQLite backup and a single-relayer lock

**Labels:** enhancement · **Milestone:** 2026-12-19

The database has no backup routine, and nothing stops two relayers from running against the same contract.

- Online backup (`VACUUM INTO` or the backup API) on a schedule, with a restore script.
- A lease in the database (or on-chain check) so a second relayer refuses to start writing.

**Done when:** a backup is restored and the service resumes from it; a second relayer logs that it is standing by.

### 16. Indexer recovers from an expired cursor

**Labels:** bug · **Milestone:** 2026-12-19

The testnet RPC kept about 7 days of events and refused an older cursor; the indexer has no way back.

- Detect the "cursor too old" error, restart from the oldest ledger the RPC still has, and record the gap.
- Show recorded gaps in `/v1/lineage` or a new endpoint.

**Done when:** a test with a mocked RPC goes through the error, the restart and the recorded gap.

---

## 2026-12-20: mainnet hardening

### 17. Mainnet profile that refuses demo settings

**Labels:** enhancement · **Milestone:** 2026-12-20

Only testnet is configured, and nothing stops `mock` prices or fault injection on a real network.

- Add the mainnet network to `caatinga.config.ts` and a separate artifacts entry.
- Refuse to start on mainnet with `JUAZEIRO_PRICE_SOURCE=mock`, `JUAZEIRO_FAULT_CRASH_AFTER_SIGN` or a single
  price source.

**Done when:** tests show each refusal with a clear error.

### 18. Multisig admin and a rehearsed upgrade

**Labels:** enhancement, documentation · **Milestone:** 2026-12-20

On mainnet a single key could replace the contract code. `ctg` has no documented multi-signature upgrade.

- Set the admin account to 2-of-3 on testnet, with keys separate from the relayer key.
- Write and rehearse the upgrade procedure (build, hash check, collect signatures, submit, hand the new artifacts
  to the relayer), plus a public notice period before upgrades.

**Done when:** one testnet upgrade is done this way and the steps are in `docs/SECURITY.md`.

### 19. Incident runbooks and WASM hash check

**Labels:** documentation · **Milestone:** 2026-12-20

`docs/SECURITY.md` lists risks but not what to do.

- Runbooks for: leaked relayer key, wrong price published, RPC down, bad upgrade.
- A script that builds the WASM from a clean checkout and compares its hash with the one about to be deployed
  (see [caatinga#414](https://github.com/Dione-b/caatinga/issues/414)).

**Done when:** the leaked-key runbook is rehearsed on testnet with `pause` and `set_relayer`.

### 20. Example consumer contract

**Labels:** enhancement, documentation · **Milestone:** 2026-12-20

Integrators need to see how to read the feed safely.

- A small contract that calls `lastprice` (#1) and refuses prices older than a limit or a `None` answer.
- Tests against the oracle contract, and a short section in the README.

**Done when:** the example builds and its tests pass in CI.
