<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/juazeiro-horizontal-dark.svg">
  <img src="docs/assets/brand/juazeiro-horizontal-light.svg" width="460" alt="Juazeiro — Oracle for Stellar">
</picture>

**An oracle relayer + event indexer for Soroban that stays up while its contract is upgraded.**

[![CI](https://github.com/kauevictor30/juazeiro/actions/workflows/ci.yml/badge.svg)](https://github.com/kauevictor30/juazeiro/actions/workflows/ci.yml)
[![Soroban](https://img.shields.io/badge/Soroban-testnet-7d00ff?logo=stellar&logoColor=white)](https://stellar.org/soroban)
[![Caatinga](https://img.shields.io/badge/Caatinga_CLI-3.14.1-2ea043)](https://caatinga.xyz)
[![Node](https://img.shields.io/badge/Node-22%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![Rust](https://img.shields.io/badge/Rust-1.91.1%2B-b7410e?logo=rust&logoColor=white)](https://www.rust-lang.org)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**English** · [Português](README.pt-BR.md)

[Quick start](#-quick-start) · [Upgrade demo](#-demo-upgrade-while-the-service-is-running) · [Failure handling](#-demo-failure-handling) · [Deployed contracts](#-deployed-on-testnet) · [Docs](#-docs)

</div>

---

Built with [Caatinga](https://caatinga.xyz) for the Latam Caatinga Bounties: *Backend, Automation & Agents* track.

> 🌳 The juazeiro is the caatinga tree that stays green through the drought.
> This service stays writable through contract upgrades.

Caatinga's own docs say its scope ends at "resolved contract IDs", and HTTP APIs and async jobs are up to the
application. Juazeiro is that application layer, built for a backend that must survive `ctg upgrade` and
`ctg deploy --upgrade` without a restart.

## 🧩 Components

```mermaid
flowchart LR
    A[caatinga.artifacts.json] -->|readArtifacts + hot reload| R[Artifact registry]
    R --> G[Upgrade Guard]
    R --> I[Lineage indexer]
    G -->|writes allowed?| L[Relayer]
    L -->|signed tx| S[(Soroban testnet)]
    S -.->|on-chain WASM hash| G
    S -->|events| I
    L --> D[(SQLite jobs)]
    I --> D
    D --> H[HTTP API]
```

| Component | What it does |
| --- | --- |
| **Artifact registry** (`src/artifacts.ts`) | Reads `caatinga.artifacts.json` through `@caatinga/core`'s `readArtifacts` (schema-validated), hot-reloads it, and only swaps to a *valid* snapshot (last-good wins). No contract ID is hardcoded anywhere. |
| **Upgrade Guard** (`src/guard.ts`) | A fail-closed circuit breaker. Before every write it compares the **on-chain WASM hash** with the artifact's `wasmHash`. If they differ (an upgrade is mid-flight) or it cannot tell (RPC down), writes pause and reads continue. When the two agree again, writes resume on their own. |
| **Relayer** (`src/relayer.ts`) | Publishes XLM/USD every round. Stale readings and one-off spikes are held back before signing (a move is accepted once the next reading confirms it). Uses write-ahead job states (`queued → signed → sent → confirmed`). The signed envelope is persisted **before** it is sent. |
| **Lineage indexer** (`src/indexer.ts`) | Follows the current contract ID **plus every ID in `history[]`**, so a redeploy does not split the price series. Lineages longer than 5 IDs are split across `getEvents` filters (up to 25). Tags each event with its payload version (v1/v2). |
| **HTTP API** (`src/api.ts`) | `/health`, `/v1/prices`, `/v1/prices/latest`, `/v1/lineage`, `/v1/jobs`, `POST /v1/rounds` (with `Idempotency-Key`). |

## 🔁 Idempotency: three layers

1. **SQLite primary key** on the idempotency key (`round:<slot>` or `api:<Idempotency-Key>`). A restart inside a slot never creates a second job.
2. **Persisted signed envelope.** After a crash, the service asks the RPC about *that exact hash*. If the tx never landed, it resends **the same bytes**, so the network dedupes it.
3. **The contract itself** rejects `round <= last_round` (`OracleError::StaleRound`). The relayer treats that as "already applied", not as an error to retry.

Retries use exponential backoff with jitter and only apply to errors classified as retryable (transport, `TRY_AGAIN_LATER`, `txBadSeq`). Contract errors are never retried blindly.

## 🚀 Quick start

Requirements: Node 22+, Rust 1.91.1+ with `wasm32v1-none`, Stellar CLI ≥ 23 (tested with 27.1.0).

```bash
git clone https://github.com/kauevictor30/juazeiro && cd juazeiro
npm install
npm test                                   # contract (v1 + v2) + service unit tests
```

### Option A: read-only against the deployed contract (no keys needed)

Indexes the contract already recorded in `caatinga.artifacts.json` and serves the API. No signer is
loaded, the relayer does not start and nothing is written on-chain; `POST /v1/rounds` answers `503`.

```bash
JUAZEIRO_READ_ONLY=1 npm start
curl localhost:8790/health                 # "writes": "disabled (read-only)"
curl localhost:8790/v1/lineage
curl localhost:8790/v1/prices/latest
```

### Option B: full deploy

```bash
# Identities: secrets stay in the Stellar CLI keystore, never in this repo
stellar keys generate deployer --network testnet --fund
stellar keys generate backend-server --network testnet --fund
```

Put your own public addresses in `caatinga.config.ts` (`ADMIN` = `stellar keys address deployer`,
`RELAYER` = `stellar keys address backend-server`), then deploy and start:

```bash
npx ctg doctor --network testnet --source deployer
npx ctg build oracle
npx ctg deploy oracle --network testnet --source deployer

cp .env.example .env                       # git-ignored
JUAZEIRO_SIGNER_IDENTITY=backend-server npm start
curl localhost:8790/health
```

> [!NOTE]
> Writing to the contract already in this repo's artifacts needs the relayer key that contract trusts,
> so Option B deploys your own (about 5 minutes). Option A needs no key.

## ⏫ Demo: upgrade while the service is running

<p align="center"><img src="docs/assets/demo/upgrade.gif" width="900" alt="In-place upgrade: writes pause, artifacts hot-swap, writes resume"></p>

<p align="center"><img src="docs/assets/demo/redeploy.gif" width="900" alt="Redeploy: the service follows the new contract ID and the lineage"></p>

Terminal 1: `JUAZEIRO_SIGNER_IDENTITY=backend-server JUAZEIRO_GUARD_INTERVAL_MS=1000 npm start`

Terminal 2:

```bash
# 1. In-place upgrade to v2 (same contract ID, new WASM; v2 events also carry a timestamp)
#    edit caatinga.config.ts: buildFeatures: ["--features", "v2"]
npx ctg upgrade oracle --network testnet --source deployer
curl localhost:8790/v1/prices/latest          # payload_version: 2

# 2. Redeploy (new contract ID): the service follows it, the lineage keeps both
npx ctg deploy oracle --network testnet --source deployer --upgrade
curl localhost:8790/v1/lineage
```

What the service logs (from [`docs/evidence/upgrade-while-running.log`](docs/evidence/upgrade-while-running.log)):

```
13:49:56 warn  [guard] WRITES PAUSED: on-chain WASM differs from artifacts — upgrade in progress ... {"artifacts":"a1222b…b3ca","ledger":"5cce7f…2aa5"}
13:49:57 warn  [artifacts] artifact changed — hot-swapping without restart {"wasmHash":"a1222b…b3ca -> 5cce7f…2aa5","upgradeStrategy":"in-place"}
13:49:57 info  [guard] WRITES ENABLED: ledger matches artifacts
...
13:51:16 warn  [artifacts] artifact changed — hot-swapping without restart {"contractId":"CALOIZ…65OG -> CD5UUK…SQMQ","upgradeStrategy":"redeploy"}
13:51:20 info  [indexer] following lineage of 2 contract id(s)
13:51:21 info  [relayer] round:179682428 signed + persisted (write-ahead) {"contractId":"CD5UUK…SQMQ"}
```

## 💥 Demo: failure handling

<p align="center"><img src="docs/assets/demo/failures.gif" width="900" alt="Flaky and down RPC: retries, fail-closed guard, backlog drains"></p>

<p align="center"><img src="docs/assets/demo/crash.gif" width="900" alt="Crash after signing: the same envelope is resent, no duplicate"></p>

```bash
npm run flaky-rpc                                            # terminal A: proxy on :8799
JUAZEIRO_RPC_URL=http://localhost:8799 JUAZEIRO_PRICE_SOURCE=mock \
  JUAZEIRO_SIGNER_IDENTITY=backend-server npm start          # terminal B
curl "localhost:8799/__flaky?rate=0.5"                       # 50% of RPC calls fail
curl localhost:8799/__down                                   # full outage → /health: writes paused
curl localhost:8799/__up                                     # backlog drains by itself

# Crash between "signed" and "sent", then restart: same tx hash is recovered, no duplicate
JUAZEIRO_FAULT_CRASH_AFTER_SIGN=1 JUAZEIRO_SIGNER_IDENTITY=backend-server npm start
JUAZEIRO_SIGNER_IDENTITY=backend-server npm start
```

Evidence: [`failure-rpc.log`](docs/evidence/failure-rpc.log) · [`failure-crash.log`](docs/evidence/failure-crash.log)

```
13:54:58 info  [relayer] round:179682449 signed + persisted (write-ahead) {"tx":"5da004…d17e"}
13:54:58 error [relayer] FAULT INJECTION: crashing after persisting tx hash, before sending it
=== RUN 2: normal restart
13:55:04 warn  [relayer] recovering 1 unfinished job(s) from a previous run {"jobs":["round:179682449:signed@5da004…d17e"]}
13:55:05 warn  [relayer] round:179682449 tx 5da004…d17e not seen on-chain — resending the SAME envelope
13:55:11 info  [relayer] round:179682449 confirmed {"tx":"5da004…d17e"}
```

API idempotency: same key + same body → `200` replay; same key + different body → `409`; no key → `400`.

## 🌐 Deployed on testnet

| | Contract ID | WASM |
| --- | --- | --- |
| current (v2, redeploy) | `CDIW43FYNCYOIY4RLWACG77WSIPEUSOGUKPLXX4GM7QOCP3SQIF5HIVE` | `5cce7f52…2aa5` |
| demo video (v1 → v2 in-place) | `CA2HF5F33VULOLVIKQSZJD5IUYWODZHRDZ6GB4WUZZCFKLFYU3QM6DNJ` | `a1222b1d…b3ca` → `5cce7f52…2aa5` |
| first run (v1 → v2 in-place) | `CALOIZUTULN4RBAT4MGPMLEHIEKDXLRBB6PHRTOI2NJ7JDXHUIV265OG` | `a1222b1d…b3ca` → `5cce7f52…2aa5` |
| other redeploys | `CD5UUK…SQMQ`, `CDH7AO…WADE` (see [friction #9](docs/FRICTION_LOG.md)) | `5cce7f52…2aa5` |

Source of truth: [`caatinga.artifacts.json`](caatinga.artifacts.json). `ctg doctor` output: [first run](docs/evidence/doctor-first.txt) · [final run](docs/evidence/doctor-final.txt).

## ⚙️ Configuration

| Env | Default | |
| --- | --- | --- |
| `JUAZEIRO_SIGNER_IDENTITY` / `JUAZEIRO_SIGNER_SECRET` | — | see [SECURITY.md](docs/SECURITY.md) |
| `JUAZEIRO_READ_ONLY` | — | `1` runs the indexer and API only: no signer, no relayer, no writes |
| `JUAZEIRO_NETWORK` | `testnet` | RPC and passphrase come from `caatinga.config.ts` |
| `JUAZEIRO_CONTRACT` | `oracle` | name in the Caatinga config/artifacts |
| `JUAZEIRO_PRICE_SOURCE` | `coingecko` | `mock` for offline demos |
| `JUAZEIRO_MAX_PRICE_AGE_MS` | `300000` | CoinGecko readings older than this are rejected |
| `JUAZEIRO_MAX_DEVIATION_PCT` | `10` | a bigger move needs a confirming reading before it is signed |
| `JUAZEIRO_ROUND_MS` | `30000` | CoinGecko's free tier rate-limits faster rounds |
| `JUAZEIRO_RPC_URL` | — | override, e.g. the flaky proxy |
| `PORT` | `8790` | |

## 📚 Docs

| Doc | Content |
| --- | --- |
| [SUBMISSION.md](docs/SUBMISSION.md) | bounty requirements → where each one is met |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | components, lifecycle and write-path flows, design decisions |
| [API.md](docs/API.md) | HTTP endpoint reference |
| [SECURITY.md](docs/SECURITY.md) | key management |
| [FRICTION_LOG.md](docs/FRICTION_LOG.md) | Caatinga friction log + usage metrics |
| [DEMO.md](docs/DEMO.md) | video script |

## 📄 License

[MIT](LICENSE)
