# Caatinga friction log

Kept live while building (2026-12-09, times are UTC-3). Each entry says what blocked, how long it cost, and the fix.

| # | Time | What happened | Cost | Fix / suggestion |
| --- | --- | --- | --- | --- |
| 1 | 10:34 | `ctg init juazeiro --minimal` names the contract `app`. Renaming it meant moving the folder and editing `Cargo.toml` and `caatinga.config.ts` by hand. | ~3 min | Suggestion: `ctg init --contract <name>`. |
| 2 | 10:37 | `ctg doctor` warned `STELLAR_SDK_UNTESTED_VERSION: 17.5.0 is newer than the last-tested 16.0.1`, so I pinned the service to **16.0.1** to stay inside the tested range. | — | See #3. |
| 3 | 10:45 | With `@stellar/stellar-sdk@16.0.1`, every `getLatestLedger`/`getEvents` call against testnet failed: `XDR Read Error: unknown StellarValueType member for value 3`. The relayer worked (simulate/send/getTransaction), but the indexer was dead. I reproduced it in isolation: 16.0.1 fails and 17.5.0 works. So the last-tested SDK cannot parse current testnet ledgers (observed on @caatinga/cli 3.14.1; re-checked on 2026-12-11: 16.0.1 still fails the same way, and `STELLAR_SDK_LAST_TESTED_VERSION` is still `16.0.1` in 3.14.2 and 3.16.0). | ~15 min | Upgraded to 17.5.0, which rewrote the XDR API (`ContractDataDurability.persistent` is a property, union arms are fields, `tx.hash()` returns `Uint8Array`), so `chain.ts` needed porting. **Suggestion:** bump the tested SDK version, or have `doctor` flag that the tested version is too old for the network. |
| 4 | 10:49 | `buildFeatures: ["v2"]` → `ctg upgrade` failed with `CAATINGA_BUILD_FAILED: unexpected argument 'v2'`. `docs/config.md` describes the field as "Cargo features passed to `stellar contract build`", but the values are **raw CLI args**. Only `config.schema.test.ts` shows the right form. `buildContract` spreads the array straight into `stellar contract build …` (observed on @caatinga/cli 3.14.1; same code in 3.14.2 and 3.16.0). | ~5 min | `buildFeatures: ["--features", "v2"]`. **Suggestion:** fix the docs wording and add an example, or accept plain feature names. The good news: the failed build left the artifacts untouched and the running service never noticed. |
| 5 | 10:49 | `@caatinga/client` explicitly excludes backend signing, and neither package exposes a way to *watch* artifacts. A long-running backend has to build reload and validation itself. | design time | Used `readArtifacts` + `loadConfig` from `@caatinga/core` (schema validation for free) plus `fs.watch`. **Suggestion:** a `watchArtifacts()` helper in core. |
| 6 | 10:49 | `ctg upgrade` changes on-chain WASM first and rewrites `caatinga.artifacts.json` afterwards. For about 1 s the ledger and the artifacts disagree (`13:49:56` guard paused → `13:49:57` artifacts swapped). A naive backend would write against an interface it has not been told about. `upgradeContractInPlace` uploads, invokes `upgrade`, then calls `writeArtifacts` (observed on @caatinga/cli 3.14.1; same order in 3.14.2 and 3.16.0). | — | This is why the Upgrade Guard exists. **Suggestion:** document the ordering in `deploy-upgrade-spec.md` so integrators know to expect the window. |
| 7 | 10:51 | After an in-place upgrade, `history[]` holds an entry with the **same** `contractId` as the current one, so consumers that list IDs have to dedupe. | ~2 min | `lineageContractIds()` dedupes. This is consistent with the spec, just worth knowing. |
| 8 | 10:57 | For a backend-only project (no `frontend` section), the final `ctg doctor` shows `✗ oracle — bindings unknown` and suggests adding a frontend. This is noisy for the Backend track, where bindings are not used. | — | Ignored. **Suggestion:** downgrade to "skipped" when no `frontend` is configured. |
| 9 | 12:58 | Preparing the demo, I set `buildFeatures: []` and ran `ctg deploy oracle --upgrade` to get a fresh v1. It took 9 s and deployed the **stale v2 WASM** still in `target/` (`CDH7AO…WADE`, `version() == 2`): `deploy` did not rebuild although `buildFeatures` had changed (observed on @caatinga/cli 3.14.1; same in 3.14.2 and 3.16.0). | ~3 min + 1 wasted contract | `ctg build oracle` first, then `deploy --upgrade` (`CA2HF5…6DNJ`, `version() == 1`). **Suggestion:** have `deploy` rebuild (or warn) when the build config is newer than the WASM. Its stale-WASM warning compares only `src/` mtimes with the WASM, so a config-only change is not caught. |

## What worked really well

- **`ctg deploy` → artifacts**: constructor args from `deployArgs` and full metadata (`rustcVersion`,
  `caatingaVersion`, `checksum`) were written on the first try. Time to first deploy was under 5 minutes.
- **`ctg upgrade`**: built, uploaded, called `upgrade()`, and recorded `upgradeStrategy: "in-place"` + history in one command.
- **`deploy --upgrade`**: kept the full chain in `history[]`, which is exactly what the lineage indexer needs.
- **`readArtifacts`** rejects malformed files with `CAATINGA_ARTIFACT_INVALID`, so the hot-reload is safe for free.
- **`ctg smoke`**: two config-driven reads verify the live contract (`version == 2`).

## Usage metrics

| Metric | Value |
| --- | --- |
| Start (`ctg init`) | 10:34:47 |
| First successful `ctg deploy` | 10:39:31 (**~4 min 44 s**, including writing the contract) |
| Template | `--minimal` |
| Commands used | `init --minimal`, `doctor`, `build`, `deploy`, `read`, `upgrade`, `deploy --upgrade`, `smoke` |
| Commands not used | `generate` (no frontend), `wire`, `sync-env`, `invoke`/`estimate`/`inspect` (the service signs with stellar-sdk), `rollback`, `migrate`, `ci`, `identity`, `zk` |
| Versions | `@caatinga/cli` 3.14.1 · `@caatinga/core` 3.14.1 · Stellar CLI 27.1.0 · rustc 1.99.0 · soroban-sdk 27.0.6 · Node 22.22.1 · `@stellar/stellar-sdk` 17.5.0 |
