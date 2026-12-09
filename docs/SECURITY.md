# Key management

Juazeiro uses two keys with different jobs, and neither ever enters the repository.

| Role | Identity | Can do | Where the secret lives |
| --- | --- | --- | --- |
| **Admin / deployer** | `deployer` | deploy, `upgrade()` the WASM | Stellar CLI keystore; used only by `ctg ... --source deployer` |
| **Relayer** | `backend-server` | `submit(round, price)` only | keystore (dev) or secret manager (prod) |

The contract enforces this split: `submit` calls `relayer.require_auth()` and `upgrade` calls
`admin.require_auth()`. A leaked relayer key can publish bad prices until it is rotated, but it cannot change the contract code.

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
- The Upgrade Guard refuses to write when the loaded signer is not the `relayer` recorded in the
  artifact's `resolvedDeployArgs`, so a misconfigured key fails closed.

## Rotation

1. `stellar keys generate backend-server-2 --network testnet --fund`
2. Deploy a contract trusting the new relayer (`ctg deploy oracle --upgrade` with the new `RELAYER` in
   `caatinga.config.ts`). The service follows the new ID from the artifacts, and the lineage keeps the old history.
3. Restart the service with `JUAZEIRO_SIGNER_IDENTITY=backend-server-2`, then remove the old key.

A production version would add a `set_relayer` admin entrypoint to rotate keys without a redeploy.

## Not in scope (stated honestly)

- No HSM/KMS signing: the key is in process memory. The next step would be a remote signer such as KMS + `signTransaction`.
- `POST /v1/rounds` has no authentication. It is a demo endpoint; put it behind auth (or x402) before exposing it.
