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

**English** · [Português](README.pt-BR.md) · [Español](README.es.md)

[▶ Demo video](https://youtu.be/eaePpmIRGOk) · [Quick start](#-quick-start) · [Upgrade demo](#-demo-upgrade-while-the-service-is-running) · [Failure handling](#-demo-failure-handling) · [Deployed contracts](#-deployed-on-testnet) · [Docs](#-docs)

</div>

---

Built with [Caatinga](https://caatinga.xyz) for the Latam Caatinga Bounties: *Backend, Automation & Agents* track.

> 🌳 The juazeiro is the caatinga tree that stays green through the drought.
> This service stays writable through contract upgrades.

Caatinga's own docs say its scope ends at "resolved contract IDs", and HTTP APIs and async jobs are up to the
application. Juazeiro is that application layer, built for a backend that must survive `ctg upgrade` and
`ctg deploy --upgrade` without a restart.

<p align="center"><img src="docs/assets/demo/dashboard.png" width="900" alt="Juazeiro dashboard: Upgrade Guard, latest XLM/USD price and price history from the testnet contract"></p>
<p align="center"><sub>The dashboard on testnet, served read-only from the API port. The prices come from demo rounds with the mock feed.</sub></p>

## 🎯 Who it's for

Public oracles such as Reflector already publish the XLM/USD price. Use one of them if that is all you need.
Juazeiro is for when you run **your own writer** next to a Soroban contract:

- **Custom feeds** that public oracles don't carry: a local asset, a BRL rate, a protocol's internal price.
  You serve them over SEP-40, so other contracts read them the way they read any oracle.
- **Keepers and relayers** (liquidation bots, reward distributors): the Upgrade Guard and the idempotent rounds
  apply to any service that signs transactions for a contract that gets upgraded.
- **Caatinga projects**: a reference for running a long-lived service on top of `caatinga.artifacts.json`.

XLM/USD is the worked example. The part you take with you is a writer that keeps writing through `upgrade` and
redeploys, and never sends a round twice.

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
    H --> W[Dashboard]
    S -.->|admin, relayer, paused| W
    K[Wallet<br/>Varial · xBull · Albedo] -->|signs pause / resume| S
    W --- K
    S -->|SEP-40 lastprice / price| C[Consumer contracts and apps]
```

| Component | What it does |
| --- | --- |
| **Artifact registry** (`src/artifacts.ts`) | Reads `caatinga.artifacts.json` through `@caatinga/core`'s `readArtifacts` (schema-validated), hot-reloads it, and only swaps to a *valid* snapshot (last-good wins). No contract ID is hardcoded anywhere. |
| **Upgrade Guard** (`src/guard.ts`) | A fail-closed circuit breaker. Before every write it compares the **on-chain WASM hash** with the artifact's `wasmHash`. If they differ (an upgrade is mid-flight) or it cannot tell (RPC down), writes pause and reads continue. When the two agree again, writes resume on their own. |
| **Relayer** (`src/relayer.ts`) | Publishes XLM/USD every round. Stale readings and one-off spikes are held back before signing (a move is accepted once the next reading confirms it). Uses write-ahead job states (`queued → signed → sent → confirmed`). The signed envelope is persisted **before** it is sent; after a restart it is resent only if the contract and WASM it was simulated against are still on-chain, otherwise it is rebuilt. Rounds land strictly in order, so a retried round is never overtaken. |
| **Lineage indexer** (`src/indexer.ts`) | Follows the current contract ID **plus every ID in `history[]`**, so a redeploy does not split the price series. Lineages longer than 5 IDs are split across `getEvents` filters (up to 25). Tags each event with its payload version (v1/v2/v3). |
| **HTTP API** (`src/api.ts`) | `/health`, `/v1/prices`, `/v1/prices/latest`, `/v1/lineage`, `/v1/jobs`, `POST /v1/rounds` (with `Idempotency-Key`). |
| **Dashboard** (`web/`) | Guard state, latest price, price history, lineage and jobs from the API. A wallet card connects Varial, xBull, Albedo and others, reads `admin()` / `relayer()` / `paused()` to show the wallet's role, and lets the admin pause or resume with a transaction the wallet signs. |

## 🔁 Idempotency: three layers

1. **SQLite primary key** on the idempotency key (`round:<timestamp>` or `api:<Idempotency-Key>`). A restart inside a slot never creates a second job.
2. **Persisted signed envelope.** After a crash, the service asks the RPC about *that exact hash*. If the tx never landed, it resends **the same bytes**, so the network dedupes it. If an upgrade or redeploy landed since it was signed, it rebuilds instead ([upgrade-window faults](#fault-injection-inside-the-upgrade-window)).
3. **The contract itself** rejects `round <= last_round` (`OracleError::StaleRound`). The relayer reads `last_round`/`latest` back and treats it as "already applied" only when the ledger holds that exact round and price.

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

Add the dashboard on the same port by building it and pointing `JUAZEIRO_WEB_DIR` at the bundle:

```bash
npm --prefix web ci && npm --prefix web run build
JUAZEIRO_READ_ONLY=1 JUAZEIRO_WEB_DIR=web/dist npm start   # http://localhost:8790
```

This is also how the public instance runs: [`render.yaml`](render.yaml) is a Render Blueprint for exactly
this setup (New → Blueprint → this repo). It holds no keys; rounds keep coming from the relayer instance.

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

▶ **[Video walkthrough (2:22)](https://youtu.be/eaePpmIRGOk)**: boot, in-place upgrade, redeploy, flaky/down RPC and crash after
signing, all against testnet. Recorded on 2026-12-09 (`CA2HF5…6DNJ` → `CDIW43…HIVE`); the
[upgrade-window fault test](#fault-injection-inside-the-upgrade-window) and its two fixes came after it and are
documented with their own logs.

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

### Fault injection inside the upgrade window

[`scripts/upgrade-window-fault.sh`](scripts/upgrade-window-fault.sh) stacks three faults inside one real `ctg upgrade`
on testnet: the service crashes right after signing a v1 envelope, the RPC is down while the upgrade lands, then the
RPC fails 50% of calls for 8 s. Run it yourself with `./scripts/upgrade-window-fault.sh` (needs the `deployer` and
`backend-server` identities from the quick start).

It found two bugs. Both are fixed in [`src/relayer.ts`](src/relayer.ts), each with a regression test that fails on
the old code:

| | Before the fix ([log](docs/evidence/upgrade-window-fault-before-fix.log)) | After the fix ([log](docs/evidence/upgrade-window-fault.log)) |
| --- | --- | --- |
| Envelope signed for v1, service back after the upgrade | resent as is → **failed on-chain** ([`07260c…b137`](https://stellar.expert/explorer/testnet/tx/07260ce158416611dc2201854e65b93ec8925e2d01a4785b69a1ac63e9cab137)) | `was signed for another contract version — rebuilding`; the v1 envelope `4e7313…eebd` never reached the network |
| Next round, queued during the outage | overtook the pending round, which the contract then rejected as stale → **one round missing** | rounds land strictly in order: the crashed round `179717735` is confirmed on v2 ([`4c7687…03a8`](https://stellar.expert/explorer/testnet/tx/4c7687f584bb7a705d69c85704eb7fac197010c4e3e98ed936fa8050f79403a8), `payloadVersion: 2`), then `…736`, `…737` |
| Failed transactions | 1 | 0 |

| Run | Contract | `ctg upgrade` tx |
| --- | --- | --- |
| before the fix | `CCA7MG…TKZC` (deploy [`65dc5a…6cf1`](https://stellar.expert/explorer/testnet/tx/65dc5a42a491be9ab2ea61cb4bcd027e4bc7252aace9d4f77d6970268b7a6cf1)) | [`07b547…58d7`](https://stellar.expert/explorer/testnet/tx/07b54782bdd950c076ccb3ea0f6bf2796760de9d993da263fb6bf19e1da358d7) |
| after the fix | `CDBBBI…HSKQ` (deploy [`882a3d…99a0`](https://stellar.expert/explorer/testnet/tx/882a3d8b6f1151edb17a8ebc78ed3861af1a8b2fab15a5988a3d99d46f2299a0)) | [`bc6760…8040`](https://stellar.expert/explorer/testnet/tx/bc6760333e69aee1bc991d8a94104270cc8c0161c6261814d335ce0030fd8040) |

A middle run with only the first fix (`CC35I7…CKJZ`, upgrade [`168de3…0672`](https://stellar.expert/explorer/testnet/tx/168de3e9e450dc2c3fc3967bf499765bfc40f054725dfde8aba885af0db70672)) still lost the crashed round to the next
one, which is how the ordering bug was found; its log was overwritten by the final run. One earlier attempt
(`CDNQYH…KKRY`, deploy [`20d3b0…0ad3`](https://stellar.expert/explorer/testnet/tx/20d3b0ecd7b89606c1103fbff1762e3babd1c11fb6a966c1ac8d64dfda900ad3)) stopped before the test because port 8790 was taken.

```
15:55:53 error [relayer] FAULT INJECTION: crashing after persisting tx hash, before sending it
15:55:54 warn  [guard] WRITES PAUSED: cannot verify on-chain WASM (Request failed with status code 503)
15:55:54 warn  [relayer] recovering 1 unfinished job(s) from a previous run {"jobs":["round:179717735:signed@4e7313…eebd"]}
15:56:03 warn  [artifacts] artifact changed — hot-swapping without restart {"wasmHash":"a1222b…b3ca -> 5cce7f…2aa5","upgradeStrategy":"in-place"}
15:56:05 warn  [relayer] round:179717735 tx 4e7313…eebd was signed for another contract version — rebuilding {"envelope":"CDBBBI…HSKQ@a1222b…b3ca","ledger":"CDBBBI…HSKQ@5cce7f…2aa5"}
15:56:13 info  [relayer] round:179717735 confirmed {"tx":"4c7687…03a8","ledger":6230744}
15:56:19 info  [relayer] round:179717736 confirmed {"tx":"aff1e6…8b89","ledger":6230745}
```

## 🌐 Deployed on testnet

| | Contract ID | WASM |
| --- | --- | --- |
| current (v1 → v2 in-place, [upgrade-window fault test](#fault-injection-inside-the-upgrade-window)) | `CDBBBI2JYQOQWOAH7SRHV5QAQMYGVFNIXHDPQ2ZJXA7KZTVLPJ6WHSKQ` | `a1222b1d…b3ca` → `5cce7f52…2aa5` |
| current until 2026-12-13 (v2, redeploy) | `CDIW43FYNCYOIY4RLWACG77WSIPEUSOGUKPLXX4GM7QOCP3SQIF5HIVE` | `5cce7f52…2aa5` |
| demo video (v1 → v2 in-place) | `CA2HF5F33VULOLVIKQSZJD5IUYWODZHRDZ6GB4WUZZCFKLFYU3QM6DNJ` | `a1222b1d…b3ca` → `5cce7f52…2aa5` |
| first run (v1 → v2 in-place) | `CALOIZUTULN4RBAT4MGPMLEHIEKDXLRBB6PHRTOI2NJ7JDXHUIV265OG` | `a1222b1d…b3ca` → `5cce7f52…2aa5` |
| other redeploys | `CD5UUK…SQMQ`, `CDH7AO…WADE` (see [friction #9](docs/FRICTION_LOG.md)) | `5cce7f52…2aa5` |
| other upgrade-window fault runs | `CDNQYH…KKRY`, `CCA7MG…TKZC`, `CC35I7…CKJZ` | `a1222b1d…b3ca` → `5cce7f52…2aa5` |

Source of truth: [`caatinga.artifacts.json`](caatinga.artifacts.json). `ctg doctor` output: [first run](docs/evidence/doctor-first.txt) · [final run](docs/evidence/doctor-final.txt).

> [!NOTE]
> The final `ctg doctor` shows `✗ oracle — bindings unknown`. **This is expected:** Juazeiro is backend-only,
> has no `frontend` section and never generates TypeScript bindings (the service builds its calls with
> `@stellar/stellar-sdk`). Every other check passes. Side effect: `ctg doctor --strict` exits with `1` on
> this project, so CI does not run it. See [friction #8](docs/FRICTION_LOG.md#8-doctor-reports-bindings-unknown-on-a-backend-only-project).

### On-chain transactions

Every step on 2026-12-09, testnet. Deployer/admin `GCD7NL…FHJ`, relayer `GDNAHX…YY3F`. Times are UTC and match
the service logs. Click a hash to open it on Stellar Expert.

**First run** (in-place upgrade + redeploy while running, [`upgrade-while-running.log`](docs/evidence/upgrade-while-running.log)):

| UTC | Step | Transaction |
| --- | --- | --- |
| 13:39:25 | upload v1 WASM `a1222b…b3ca` | [`11fbfe175984981316adcc89652203e2b3daf4fc1ccb60accf0fcdf1d3ea2408`](https://stellar.expert/explorer/testnet/tx/11fbfe175984981316adcc89652203e2b3daf4fc1ccb60accf0fcdf1d3ea2408) |
| 13:39:30 | deploy `CALOIZ…65OG` (v1) | [`e0c8bb0e2e9310323f6b95477310ae806ed286a91cdd27b294f563ed7beaf82a`](https://stellar.expert/explorer/testnet/tx/e0c8bb0e2e9310323f6b95477310ae806ed286a91cdd27b294f563ed7beaf82a) |
| 13:49:25 | last relayer write on v1 (round 179682416) | [`990c5efdb903270e906999fb2c7d0c3091e25e75363faf8d07d2ca092fdcdf7b`](https://stellar.expert/explorer/testnet/tx/990c5efdb903270e906999fb2c7d0c3091e25e75363faf8d07d2ca092fdcdf7b) |
| 13:49:50 | upload v2 WASM `5cce7f…2aa5` | [`029eb05e8e7f52bbd0e7112d7bd7775d12eb61e78b2a1139cf71e0894e2ebc27`](https://stellar.expert/explorer/testnet/tx/029eb05e8e7f52bbd0e7112d7bd7775d12eb61e78b2a1139cf71e0894e2ebc27) |
| 13:49:55 | **in-place `upgrade()`** on `CALOIZ…65OG` | [`e1f192367426f7b6ce025d8dc2ff7ed3e1e5c3f2696c138f1ae058dc507a5fc3`](https://stellar.expert/explorer/testnet/tx/e1f192367426f7b6ce025d8dc2ff7ed3e1e5c3f2696c138f1ae058dc507a5fc3) |
| 13:50:35 | first relayer write on v2, same contract (round 179682423) | [`3990d7cae7daf67bb8e6e5abd83d52d57a79d1bead1876fcee06328ff7a4b8ed`](https://stellar.expert/explorer/testnet/tx/3990d7cae7daf67bb8e6e5abd83d52d57a79d1bead1876fcee06328ff7a4b8ed) |
| 13:51:15 | **redeploy** `CD5UUK…SQMQ` | [`e6ddb503ce541b38ae69a57fd1db271e8f634c78d5679b56a30bd34c7ddfc949`](https://stellar.expert/explorer/testnet/tx/e6ddb503ce541b38ae69a57fd1db271e8f634c78d5679b56a30bd34c7ddfc949) |
| 13:51:25 | first relayer write on `CD5UUK…SQMQ` (round 179682428) | [`7efa5d4b6b774aecbb3a63ffa264c6e5332517a68f355e3fe42859845f598a3f`](https://stellar.expert/explorer/testnet/tx/7efa5d4b6b774aecbb3a63ffa264c6e5332517a68f355e3fe42859845f598a3f) |
| 13:55:10 | crash recovery: the envelope signed before the crash, resent with the same hash (round 179682449, [`failure-crash.log`](docs/evidence/failure-crash.log)) | [`5da0046a45adff47a352a49ee08377cd21d5240f11cdaa2fcc1586e226afd17e`](https://stellar.expert/explorer/testnet/tx/5da0046a45adff47a352a49ee08377cd21d5240f11cdaa2fcc1586e226afd17e) |

**Demo video run** ([`demo-recording.log`](docs/evidence/demo-recording.log)). Both WASMs were already uploaded, so no upload transactions:

| UTC | Step | Transaction |
| --- | --- | --- |
| 15:58:05 | redeploy `CDH7AO…WADE`, stale v2 WASM by mistake ([friction #9](docs/FRICTION_LOG.md#9-deploy---upgrade-ships-a-stale-wasm-after-a-buildfeatures-change)) | [`0257a8e1de038f86c57f9df4e91912167b8f48c41b5bd2969c7c55f5a6599931`](https://stellar.expert/explorer/testnet/tx/0257a8e1de038f86c57f9df4e91912167b8f48c41b5bd2969c7c55f5a6599931) |
| 15:58:35 | redeploy `CA2HF5…6DNJ` (v1) | [`68ae6bb0f3f21c356499e5da6dfbc179f176f6731975b5766034b0dbf05c8d96`](https://stellar.expert/explorer/testnet/tx/68ae6bb0f3f21c356499e5da6dfbc179f176f6731975b5766034b0dbf05c8d96) |
| 16:00:15 | last relayer write on v1 (round 179683201) | [`0b22183996db6b0de5dd3d491ad88238b7b67061f4034d7b3117ca5c84390eaf`](https://stellar.expert/explorer/testnet/tx/0b22183996db6b0de5dd3d491ad88238b7b67061f4034d7b3117ca5c84390eaf) |
| 16:00:20 | **in-place `upgrade()`** on `CA2HF5…6DNJ` | [`ebb47cf86b83c86ed5c38994485cfebfbee5196378dcbeb56d54d698a77ced9f`](https://stellar.expert/explorer/testnet/tx/ebb47cf86b83c86ed5c38994485cfebfbee5196378dcbeb56d54d698a77ced9f) |
| 16:00:25 | first relayer write on v2, same contract (round 179683202) | [`938c2376d03e7aaa97bc49b7ae42bd6bf273a6870f995bb64bf018370ba0d45d`](https://stellar.expert/explorer/testnet/tx/938c2376d03e7aaa97bc49b7ae42bd6bf273a6870f995bb64bf018370ba0d45d) |
| 16:00:35 | **redeploy** `CDIW43…HIVE` (current until 2026-12-13) | [`077edbff71b3a36c9bb2049838f06473d20d345141b0aa2399d579a3b47166af`](https://stellar.expert/explorer/testnet/tx/077edbff71b3a36c9bb2049838f06473d20d345141b0aa2399d579a3b47166af) |
| 16:00:45 | first relayer write on `CDIW43…HIVE` (round 179683204) | [`2213efc08e1009cd80a960289b06b49f80c4158ccb9200d97acbeef8ec605737`](https://stellar.expert/explorer/testnet/tx/2213efc08e1009cd80a960289b06b49f80c4158ccb9200d97acbeef8ec605737) |

**Rejections never reach the ledger.** Horizon lists **1 failed transaction** for the relayer out of more than 7,000
(`include_failed=true`): [`07260c…b137`](https://stellar.expert/explorer/testnet/tx/07260ce158416611dc2201854e65b93ec8925e2d01a4785b69a1ac63e9cab137), the upgrade-window bug reproduced on purpose before it was fixed
([details](#fault-injection-inside-the-upgrade-window)). Every rejection happens before anything is submitted, so it
has no transaction hash:

| Rejection | Where it is caught | Evidence |
| --- | --- | --- |
| Replayed round (`api:demo-1` sent again after a crash) | contract, during simulation | [`failure-crash.log`](docs/evidence/failure-crash.log) line 34: `contract rejected replay — marked done` |
| Same idempotency key, different body | API, `409` | [`failure-crash.log`](docs/evidence/failure-crash.log) lines 25–27 |
| Write while on-chain WASM ≠ artifacts (upgrade window) or RPC down | Upgrade Guard, writes paused | `WRITES PAUSED` in [`upgrade-while-running.log`](docs/evidence/upgrade-while-running.log) and [`failure-rpc.log`](docs/evidence/failure-rpc.log) |

Check it yourself:

```bash
curl -s https://horizon-testnet.stellar.org/transactions/07260ce158416611dc2201854e65b93ec8925e2d01a4785b69a1ac63e9cab137 | jq .successful   # false: the bug, reproduced before the fix
curl -s https://horizon-testnet.stellar.org/transactions/4c7687f584bb7a705d69c85704eb7fac197010c4e3e98ed936fa8050f79403a8 | jq .successful   # true: the same scenario after the fix
```

To scan the whole account, page through
`https://horizon-testnet.stellar.org/accounts/GDNAHXDGXQW2DDKGAWM6SSZEW6LNDEZCKZDDZUIFXL7B3ZUQKOZYYY3F/transactions?include_failed=true&limit=200`
following `_links.next` and count `successful == false`.

## ⚙️ Configuration

| Env | Default | |
| --- | --- | --- |
| `JUAZEIRO_SIGNER_IDENTITY` / `JUAZEIRO_SIGNER_SECRET` | — | see [SECURITY.md](docs/SECURITY.md) |
| `JUAZEIRO_READ_ONLY` | — | `1` runs the indexer and API only: no signer, no relayer, no writes |
| `JUAZEIRO_WEB_DIR` | — | serve the built dashboard (e.g. `web/dist`) from the API port |
| `JUAZEIRO_NETWORK` | `testnet` | RPC and passphrase come from `caatinga.config.ts` |
| `JUAZEIRO_CONTRACT` | `oracle` | name in the Caatinga config/artifacts |
| `JUAZEIRO_PRICE_SOURCE` | `median` | Median of CoinGecko, Kraken and Coinbase (round skipped with fewer than 2 answers); `coingecko` alone; `mock` for offline demos |
| `JUAZEIRO_MAX_PRICE_AGE_MS` | `300000` | CoinGecko readings older than this are rejected |
| `JUAZEIRO_MAX_DEVIATION_PCT` | `10` | a bigger move needs a confirming reading before it is signed |
| `JUAZEIRO_MAX_JOB_AGE_MS` | `120000` | a queued round older than this expires instead of landing late (contract limit: 300 s) |
| `JUAZEIRO_API_TOKEN` | — | enables `POST /v1/rounds` behind `Authorization: Bearer <token>`; unset = route off |
| `JUAZEIRO_ROUND_MS` | `30000` | how often the price is read; CoinGecko's free tier rate-limits faster rounds |
| `JUAZEIRO_PUBLISH_DEVIATION_PCT` | `0.5` | publish at once when the price moved more than this since the last published round |
| `JUAZEIRO_HEARTBEAT_MS` | `240000` | publish a flat price at least this often; plus `JUAZEIRO_ROUND_MS` it must stay within the contract `resolution` (300 s), or the service refuses to start |
| `JUAZEIRO_RPC_URL` | — | override, e.g. the flaky proxy |
| `JUAZEIRO_DB` | `./data/juazeiro.db` | SQLite file for jobs and indexed events |
| `JUAZEIRO_GUARD_INTERVAL_MS` | `3000` | how often the Upgrade Guard compares ledger and artifacts |
| `JUAZEIRO_INDEXER_INTERVAL_MS` | `5000` | how often the indexer polls `getEvents` |
| `JUAZEIRO_BACKFILL_LEDGERS` | `2000` | ledgers to backfill on the first start |
| `JUAZEIRO_FAULT_CRASH_AFTER_SIGN` | — | `1` exits right after an envelope is signed and persisted (failure demos only) |
| `PORT` | `8790` | |

## 📚 Docs

| Doc | Content |
| --- | --- |
| [SUBMISSION.md](docs/SUBMISSION.md) | bounty requirements → where each one is met |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | components, lifecycle and write-path flows, design decisions |
| [API.md](docs/API.md) | HTTP endpoint reference |
| [SECURITY.md](docs/SECURITY.md) | key management |
| [FRICTION_LOG.md](docs/FRICTION_LOG.md) | Caatinga friction log + usage metrics |
| [DEMO.md](docs/DEMO.md) | video script ([watch it](https://youtu.be/eaePpmIRGOk)) |

## 📄 License

[MIT](LICENSE)
