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
  "indexer": { "latestLedger": 6160177 }
}
```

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
      "ledger": 6160119,
      "ledger_closed_at": "2026-12-09T13:50:45Z",
      "tx_hash": "9e6b5d7d02a359630db29d2984f2aa521867849dfc49c04dca74d3f41c5d7dbc"
    }
  ]
}
```

`payload_version` is `1` for events from the v1 WASM (`emitted_at: null`) and `2` for v2 (the event
carries the ledger timestamp).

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

## `GET /v1/jobs`

Recent relayer jobs, newest round first (`limit`, default 20). Signed envelopes are not exposed.

`status`: `queued` · `signed` · `sent` · `confirmed` · `already-applied` · `failed`

## `POST /v1/rounds`

Submit a price manually, for example from an agent or another service.

| Header | |
| --- | --- |
| `Idempotency-Key` | **required**, `[A-Za-z0-9_:.-]{1,128}` |

```bash
curl -X POST localhost:8790/v1/rounds \
  -H "Idempotency-Key: my-feed-2026-12-09T14:00" \
  -d '{"round": 179700000, "price": "1240000"}'
```

| Response | When |
| --- | --- |
| `202 {"replayed": false, "job": {...}}` | New job queued |
| `200 {"replayed": true, "job": {...}}` | Same key, same body: returns the existing job, does nothing new |
| `409 {"error": "idempotency_key_reused_with_different_payload"}` | Same key, different body |
| `400` | Missing or invalid key, invalid JSON, or `round`/`price` not positive integers |

`round` must be greater than the contract's `last_round`. Otherwise the contract rejects it and the job
ends as `already-applied`. Scheduler rounds are `floor(unix_ms / JUAZEIRO_ROUND_MS)`.

> No authentication: this is a demo endpoint. See [SECURITY.md](SECURITY.md#not-in-scope-stated-honestly).
