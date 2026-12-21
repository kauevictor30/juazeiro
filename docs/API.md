# HTTP API

Base URL: `http://localhost:8790` (`PORT`). All responses are JSON. Prices are integer strings with
**7 decimals** (`"1239660"` = $0.1239660). Reads keep working while writes are paused.

## `GET /health`

Service status and Upgrade Guard state. `status` is `"degraded"` whenever writes are paused.

```json
{
  "status": "ok",
  "writes": "enabled",
  "reads": "enabled",
  "guard": {
    "writable": true,
    "reason": "ledger matches artifacts",
    "contractId": "CD5UUKQ3ACNEVAUA2CV42QHBEHSXF6CRRK6PUFXOO4EGEA25Q44GSQMQ",
    "artifactWasmHash": "5cce7f52123159bcc2d8d0113f7d0267b87a2d1c62e4a7c8feecfead08ed2aa5",
    "onChainWasmHash": "5cce7f52123159bcc2d8d0113f7d0267b87a2d1c62e4a7c8feecfead08ed2aa5",
    "checkedAt": "2026-12-09T13:53:31.198Z"
  },
  "contract": {
    "name": "oracle",
    "network": "testnet",
    "contractId": "CD5UUKQ3ACNEVAUA2CV42QHBEHSXF6CRRK6PUFXOO4EGEA25Q44GSQMQ",
    "wasmHash": "5cce7f52…2aa5",
    "upgradeStrategy": "redeploy"
  },
  "indexer": { "latestLedger": 6160177 },
  "rpc": {
    "url": "https://soroban-testnet.stellar.org",
    "networkPassphrase": "Test SDF Network ; September 2015"
  }
}
```

`rpc` is the public RPC endpoint and passphrase from `caatinga.config.ts`. The dashboard uses it to read the contract
and to have a wallet sign for the same network. It is never `JUAZEIRO_RPC_URL`, which may carry a provider key.

Possible `guard.reason` values when `writable` is `false`:

| Reason | Meaning |
| --- | --- |
| `on-chain WASM differs from artifacts — upgrade in progress or artifacts out of date` | An upgrade is mid-flight, or someone upgraded without committing artifacts. |
| `cannot verify on-chain WASM (...)` | The RPC failed 3 times in a row. |
| `signer G… is not the contract relayer G…` | The wrong key is configured. |

## `GET /v1/prices`

Indexed price events across the whole lineage, newest first.

| Query | Default | |
| --- | --- | --- |
| `limit` | `20` | 1–200 |
| `contractId` | — | only events from this contract instance |

```json
{
  "items": [
    {
      "id": "0026457509644525568-0000000000",
      "contract_id": "CALOIZUTULN4RBAT4MGPMLEHIEKDXLRBB6PHRTOI2NJ7JDXHUIV265OG",
      "round": 179682424,
      "price": "1239660",
      "emitted_at": 1796824245,
      "payload_version": 2,
      "corrected_from": null,
      "ledger": 6160119,
      "ledger_closed_at": "2026-12-09T13:50:45Z",
      "tx_hash": "9e6b5d7d02a359630db29d2984f2aa521867849dfc49c04dca74d3f41c5d7dbc"
    }
  ]
}
```

`payload_version` tells which event layout the contract emitted. The topics are always `("price", round)`, so the
series stays continuous across an in-place upgrade:

| `payload_version` | Event data | `emitted_at` |
| --- | --- | --- |
| `1` | `price` (default build) | `null` |
| `2` | `(price, ledger_timestamp)` (v2 WASM before `#[contractevent]`) | ledger timestamp |
| `3` | `{ price, ledger_timestamp }` (`#[contractevent]`, `--features v2`) | ledger timestamp |

`corrected_from` is `null` unless the admin corrected the round with `correct_last_price`: then `price` is the
corrected value and `corrected_from` the price the relayer first published.

## `GET /v1/prices/latest`

The single newest event (same shape as one `items` entry). Returns `404 {"error":"no_prices_indexed_yet"}` when none have been indexed.

## `GET /v1/lineage`

Every contract instance that has backed this logical contract, current first, built from the artifact's
`history[]`. In-place upgrades repeat the same `contractId` with a different `wasmHash`, and
`indexedEvents` counts events per contract ID.

```json
{
  "contract": "oracle",
  "network": "testnet",
  "members": [
    { "contractId": "CD5UUK…SQMQ", "wasmHash": "5cce7f…2aa5", "upgradeType": "redeploy", "current": true, "indexedEvents": 2 },
    { "contractId": "CALOIZ…65OG", "wasmHash": "5cce7f…2aa5", "reason": "upgrade", "upgradeType": "new-contract", "current": false, "indexedEvents": 18 },
    { "contractId": "CALOIZ…65OG", "wasmHash": "a1222b…b3ca", "reason": "upgrade", "upgradeType": "in-place", "current": false, "indexedEvents": 18 }
  ]
}
```

(IDs are shortened here; the API returns full strkeys plus `deployedAt` and `supersededAt`.)

`gaps` lists ledger ranges the indexer never read: the RPC keeps a limited window (about 7 days on testnet), and when
the stored cursor falls out of it the indexer restarts from the oldest ledger the RPC still has. Events in those ranges
are missing from `/v1/prices`.

```json
"gaps": [{ "fromLedger": 6170000, "toLedger": 6178430, "detectedAt": "2026-12-17T14:02:11.000Z" }]
```

## `GET /v1/jobs`

Recent relayer jobs, newest round first (`limit`, default 20). Signed envelopes are not exposed.

`status`: `queued` · `signed` · `sent` · `confirmed` · `already-applied` · `failed` · `expired`

## `POST /v1/rounds`

Submit a price manually, for example from an agent or another service.

| Header | |
| --- | --- |
| `Idempotency-Key` | **required**, `[A-Za-z0-9_:.-]{1,128}` |
| `Authorization` | **required**, `Bearer <JUAZEIRO_API_TOKEN>` |

The route is off (`403`) unless the server sets `JUAZEIRO_API_TOKEN`.

```bash
curl -X POST localhost:8790/v1/rounds \
  -H "Idempotency-Key: my-feed-2026-12-09T14:00" \
  -H "Authorization: Bearer $JUAZEIRO_API_TOKEN" \
  -d "{\"round\": $(date +%s), \"price\": \"1240000\"}"
```

| Response | When |
| --- | --- |
| `202 {"replayed": false, "job": {...}}` | New job queued |
| `200 {"replayed": true, "job": {...}}` | Same key, same body: returns the existing job, does nothing new |
| `409 {"error": "idempotency_key_reused_with_different_payload"}` | Same key, different body |
| `400` | Missing or invalid key, invalid JSON, or `round`/`price` not positive integers |
| `401` | Missing or wrong bearer token |
| `403 {"error": "rounds_api_disabled"}` | `JUAZEIRO_API_TOKEN` is not set on the server |
| `422 {"error": "round_rejected", "reason": ...}` | Round outside the window, or price failed the deviation check |

`round` is the unix time (seconds) the price was observed. It must be at most 30 s in the future and no
older than `JUAZEIRO_MAX_JOB_AGE_MS`, and greater than the contract's `last_round`. Rounds go through the
same checks as the scheduler's, whose rounds are the start of each `JUAZEIRO_ROUND_MS` slot. A job that
waits in the queue past the max age ends as `expired` instead of landing late. If the contract answers
`StaleRound`, the job is `already-applied` only when the ledger holds that exact round and price;
otherwise it is `failed`.
