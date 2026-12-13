# Submission checklist

Latam Caatinga Bounties: **Backend, Automation & Agents**. Each requirement is mapped to where it is met.

## Rules

| Rule | Where |
| --- | --- |
| Deploy at least one Soroban contract using Caatinga | `ctg deploy oracle`: [`caatinga.config.ts`](../caatinga.config.ts), [`caatinga.artifacts.json`](../caatinga.artifacts.json) |
| Resolve contract IDs from Caatinga artifacts, not hardcoded | [`src/artifacts.ts`](../src/artifacts.ts) (`readArtifacts` from `@caatinga/core`); the network comes from `loadConfig` in [`src/main.ts`](../src/main.ts) |
| Continued operation after a contract upgrade | In-place and redeploy, both while running: [`evidence/upgrade-while-running.log`](evidence/upgrade-while-running.log). Every deploy, upload, `upgrade()` and the relayer writes around them, with full tx hashes: [README › On-chain transactions](../README.md#on-chain-transactions) |
| Error handling, retries and idempotency | [`src/retry.ts`](../src/retry.ts), [`src/chain.ts`](../src/chain.ts) (error classes), [`src/relayer.ts`](../src/relayer.ts) (write-ahead + reconcile), [ARCHITECTURE.md](ARCHITECTURE.md#write-path-one-round) |
| Secure key management, no committed secrets | [SECURITY.md](SECURITY.md), [`.env.example`](../.env.example), [`.gitignore`](../.gitignore) |
| Runnable backend service | `npm start`: [README quick start](../README.md#quick-start) |

## Deliverables

| Deliverable | Where |
| --- | --- |
| Public GitHub repository | https://github.com/kauevictor30/juazeiro |
| Backend startup instructions | [README.md](../README.md#quick-start) |
| Contract deployment configuration and artifacts | [`caatinga.config.ts`](../caatinga.config.ts) · [`caatinga.artifacts.json`](../caatinga.artifacts.json) · [`contracts/oracle`](../contracts/oracle/src/lib.rs) |
| Upgrade while the service is running | [`evidence/upgrade-while-running.log`](evidence/upgrade-while-running.log) + video |
| Evidence of failure handling | [`evidence/failure-rpc.log`](evidence/failure-rpc.log) (flaky + outage) · [`evidence/failure-crash.log`](evidence/failure-crash.log) (crash after sign, API idempotency) · faults **inside the upgrade window** (crash + RPC down + flaky RPC during a real `ctg upgrade`): [`evidence/upgrade-window-fault-before-fix.log`](evidence/upgrade-window-fault-before-fix.log) → [`evidence/upgrade-window-fault.log`](evidence/upgrade-window-fault.log), [README](../README.md#fault-injection-inside-the-upgrade-window) |
| Demo video (≤ 3 min) | [youtu.be/eaePpmIRGOk](https://youtu.be/eaePpmIRGOk). Script: [DEMO.md](DEMO.md) · raw output of the recorded run: [`evidence/demo-recording.log`](evidence/demo-recording.log) |
| Caatinga friction log | [FRICTION_LOG.md](FRICTION_LOG.md) |

## Event-specific requirements (from the bounty page)

| Requirement | Where |
| --- | --- |
| Open-source license | [LICENSE](../LICENSE) (MIT) |
| `ctg doctor` output, first and final run | [`evidence/doctor-first.txt`](evidence/doctor-first.txt) · [`evidence/doctor-final.txt`](evidence/doctor-final.txt) |
| Usage metrics (time to first deploy, commands, versions, template) | [FRICTION_LOG.md › Usage metrics](FRICTION_LOG.md#usage-metrics) |
| Testnet only, deployed through Caatinga, artifacts never hand-edited | Every artifact change was written by `ctg deploy` / `ctg upgrade` and committed unmodified. `git log -- caatinga.artifacts.json` lists the 4 commits that touched it, each entry carries the fields Caatinga writes (`caatingaVersion`, `checksum`, `history`), and the last upgrade and redeploy were recorded live in [`evidence/demo-recording.log`](evidence/demo-recording.log). Git shows what changed, not which tool wrote it, so this is our statement rather than a proof |
| Tests | `npm test`: 3 contract tests × 2 feature sets + 10 service tests. [CI](https://github.com/kauevictor30/juazeiro/actions/workflows/ci.yml) runs `npm run typecheck` and `npm test` on every push |

## Before submitting

- [x] Push to a public GitHub repo and fill in the link above
- [x] Upload the video and fill in the link above
- [x] Submit both links on GrantFox
