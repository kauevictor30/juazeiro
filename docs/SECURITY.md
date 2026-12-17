# Key management

Juazeiro uses two keys with different jobs, and neither ever enters the repository.

| Role | Identity | Can do | Where the secret lives |
| --- | --- | --- | --- |
| **Admin / deployer** | `deployer` | deploy, `upgrade()` the WASM, `set_relayer`, `pause`/`unpause`, admin transfer | Stellar CLI keystore; used only by `ctg ... --source deployer` |
| **Relayer** | `backend-server` | `submit(round, price)` only | keystore (dev) or secret manager (prod) |

The contract enforces this split: `submit` calls `relayer.require_auth()` and `upgrade` calls
`admin.require_auth()`. A leaked relayer key can publish bad prices until the admin pauses the contract
or rotates the key, but it cannot change the contract code. It also cannot freeze the feed: every round
is the observation time in unix seconds and must sit within 30 s ahead / 300 s behind the ledger clock,
so a huge round is refused instead of making every later round look stale.

## Rules

- `caatinga.config.ts` holds **public addresses only** (`G...`). Caatinga's `--source` is always an
  identity alias, never a secret, as the Caatinga docs require.
- `.env`, `.env.*` (except `.env.example`), `data/` and `*.db` are git-ignored. The database stores signed
  envelopes, which are public once broadcast, but never secrets.
- The service loads the relayer key once at boot (`src/signer.ts`) and keeps it in memory only:
  - **dev:** `JUAZEIRO_SIGNER_IDENTITY=backend-server` reads it from the local Stellar CLI keystore.
  - **prod:** `JUAZEIRO_SIGNER_SECRET` is injected by the platform's secret manager (Docker/K8s secret,
    AWS Secrets Manager, Vault). After reading it, the service deletes the variable from `process.env`
    so child processes do not inherit it.
- The secret never appears in logs: only the public key is logged at startup.
- The Upgrade Guard refuses to write when the loaded signer is not the `relayer()` stored in the
  contract (read from the ledger, not the artifacts), so a misconfigured or rotated-out key fails closed.

## Emergency controls

All admin-only, all emit an event, none changes the contract address.

| Entrypoint | Effect |
| --- | --- |
| `pause()` / `unpause()` | `submit` fails with `Paused` (#5); reads keep working. The relayer holds queued jobs and lets them expire. |
| `set_relayer(new_relayer)` | Rotates the relayer key in place. |
| `propose_admin(new_admin)` → `accept_admin()` | Two-step transfer: the current admin stays in charge until the new account signs `accept_admin`. |

```bash
ID=$(jq -r .networks.testnet.contracts.oracle.contractId caatinga.artifacts.json)
stellar contract invoke --id $ID --source deployer --network testnet -- pause
```

## Rotation

1. `stellar keys generate backend-server-2 --network testnet --fund`
2. `stellar contract invoke --id $ID --source deployer --network testnet -- set_relayer --new_relayer $(stellar keys address backend-server-2)`
   The old key is refused from the next ledger on; the Upgrade Guard of a service still running it pauses writes.
3. Restart the service with `JUAZEIRO_SIGNER_IDENTITY=backend-server-2`, then remove the old key.

## Not in scope (stated honestly)

- No HSM/KMS signing: the key is in process memory. The next step would be a remote signer such as KMS + `signTransaction`.
- `POST /v1/rounds` is off unless `JUAZEIRO_API_TOKEN` is set, and then needs `Authorization: Bearer <token>`.
  It runs the scheduler's checks (round window, deviation) but has no rate limit: keep it on a private network.
- The admin is a single key on testnet. Mainnet needs a multisig admin account (e.g. 2 of 3), separate from the relayer.
- Price data licences are not confirmed yet: publishing on-chain is redistribution, and CoinGecko's free plan does not
  allow it. Status, quotas and open questions per source are in [DATA_SOURCES.md](DATA_SOURCES.md).
