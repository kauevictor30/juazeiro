# Caatinga friction log

Kept live while building (2026-12-09, times are UTC-3). Each entry says what blocked, how long it cost, and the fix.
Steps to reproduce each item are in [Reproduction](#reproduction) below.

Severity: **High** = a silent wrong result, or a core path broken with the documented setup. **Medium** = blocks
you or risks a bug, with a workaround. **Low** = noise or a small papercut.

| # | Time | Severity | What happened | Cost | Fix / suggestion |
| --- | --- | --- | --- | --- | --- |
| 1 | 10:34 | Low | `ctg init juazeiro --minimal` names the contract `app`. Renaming it meant moving the folder and editing `Cargo.toml` and `caatinga.config.ts` by hand. | ~3 min | Suggestion: `ctg init --contract <name>`. |
| 2 | 10:37 | Low | `ctg doctor` warned `STELLAR_SDK_UNTESTED_VERSION: 17.5.0 is newer than the last-tested 16.0.1`, so I pinned the service to **16.0.1** to stay inside the tested range. | — | See #3. |
| 3 | 10:45 | **High** | With `@stellar/stellar-sdk@16.0.1`, every `getLatestLedger`/`getEvents` call against testnet failed: `XDR Read Error: unknown StellarValueType member for value 3`. The relayer worked (simulate/send/getTransaction), but the indexer was dead. I reproduced it in isolation: 16.0.1 fails and 17.5.0 works. So the last-tested SDK cannot parse current testnet ledgers (observed on @caatinga/cli 3.14.1; re-checked on 2026-12-11: 16.0.1 still fails the same way, and `STELLAR_SDK_LAST_TESTED_VERSION` is still `16.0.1` in 3.14.2 and 3.16.0). | ~15 min | Upgraded to 17.5.0, which rewrote the XDR API (`ContractDataDurability.persistent` is a property, union arms are fields, `tx.hash()` returns `Uint8Array`), so `chain.ts` needed porting. **Suggestion:** bump the tested SDK version, or have `doctor` flag that the tested version is too old for the network. |
| 4 | 10:49 | Medium | `buildFeatures: ["v2"]` → `ctg upgrade` failed with `CAATINGA_BUILD_FAILED: unexpected argument 'v2'`. `docs/config.md` describes the field as "Cargo features passed to `stellar contract build`", but the values are **raw CLI args**. Only `config.schema.test.ts` shows the right form. `buildContract` spreads the array straight into `stellar contract build …` (observed on @caatinga/cli 3.14.1; same code in 3.14.2 and 3.16.0). | ~5 min | `buildFeatures: ["--features", "v2"]`. **Suggestion:** fix the docs wording and add an example, or accept plain feature names. The good news: the failed build left the artifacts untouched and the running service never noticed. |
| 5 | 10:49 | Medium | `@caatinga/client` explicitly excludes backend signing, and neither package exposes a way to *watch* artifacts. A long-running backend has to build reload and validation itself. | design time | Used `readArtifacts` + `loadConfig` from `@caatinga/core` (schema validation for free) plus `fs.watch`. **Suggestion:** a `watchArtifacts()` helper in core. |
| 6 | 10:49 | Medium | `ctg upgrade` changes on-chain WASM first and rewrites `caatinga.artifacts.json` afterwards. For about 1 s the ledger and the artifacts disagree (`13:49:56` guard paused → `13:49:57` artifacts swapped). A naive backend would write against an interface it has not been told about. `upgradeContractInPlace` uploads, invokes `upgrade`, then calls `writeArtifacts` (observed on @caatinga/cli 3.14.1; same order in 3.14.2 and 3.16.0). | — | This is why the Upgrade Guard exists. **Suggestion:** document the ordering in `deploy-upgrade-spec.md` so integrators know to expect the window. Upstream: [Dione-b/caatinga#411](https://github.com/Dione-b/caatinga/issues/411). |
| 7 | 10:51 | Low | After an in-place upgrade, `history[]` holds an entry with the **same** `contractId` as the current one, so consumers that list IDs have to dedupe. | ~2 min | `lineageContractIds()` dedupes. This is consistent with the spec, just worth knowing. Upstream: [Dione-b/caatinga#412](https://github.com/Dione-b/caatinga/issues/412). |
| 8 | 10:57 | Low | For a backend-only project (no `frontend` section), the final `ctg doctor` shows `✗ oracle — bindings unknown` and suggests adding a frontend. This is noisy for the Backend track, where bindings are not used. | — | Ignored. **Suggestion:** downgrade to "skipped" when no `frontend` is configured. Upstream: [Dione-b/caatinga#413](https://github.com/Dione-b/caatinga/issues/413). |
| 9 | 12:58 | **High** | Preparing the demo, I set `buildFeatures: []` and ran `ctg deploy oracle --upgrade` to get a fresh v1. It took 9 s and deployed the **stale v2 WASM** still in `target/` (`CDH7AO…WADE`, `version() == 2`): `deploy` did not rebuild although `buildFeatures` had changed (observed on @caatinga/cli 3.14.1; same in 3.14.2 and 3.16.0). | ~3 min + 1 wasted contract | `ctg build oracle` first, then `deploy --upgrade` (`CA2HF5…6DNJ`, `version() == 1`). **Suggestion:** have `deploy` rebuild (or warn) when the build config is newer than the WASM. Its stale-WASM warning compares only `src/` mtimes with the WASM, so a config-only change is not caught. Upstream: [Dione-b/caatinga#414](https://github.com/Dione-b/caatinga/issues/414). |

## Reproduction

All steps were run with `@caatinga/cli` 3.14.1, Stellar CLI 27.1.0 and an identity `deployer` funded on testnet.
"Expected" is what the Caatinga docs or a reasonable user would expect; "Observed" is what happened.

### 1. `init --minimal` has no way to name the contract

**Severity:** Low

1. `npx ctg init demo --minimal && cd demo`
2. `ls contracts/`

**Expected:** a way to pick the contract name at init. **Observed:** the contract is always `contracts/app`; renaming
means moving the folder and editing `Cargo.toml` and `caatinga.config.ts` by hand.

### 2. `doctor` warns that the installed SDK is newer than the tested one

**Severity:** Low (only misleading because of #3)

1. `npm i @stellar/stellar-sdk@17.5.0`
2. `npx ctg doctor --network testnet --source deployer`

**Observed:** `STELLAR_SDK_UNTESTED_VERSION: 17.5.0 is newer than the last-tested 16.0.1`. Following the warning and
pinning 16.0.1 leads straight into #3.

### 3. The last-tested SDK cannot read current testnet ledgers

**Severity:** High. Already reported upstream as
[Dione-b/caatinga#384](https://github.com/Dione-b/caatinga/issues/384).

1. `npm i @stellar/stellar-sdk@16.0.1`
2. `node -e "import('@stellar/stellar-sdk').then(async ({rpc}) => console.log(await new rpc.Server('https://soroban-testnet.stellar.org').getLatestLedger()))"`
3. Repeat with `@stellar/stellar-sdk@17.5.0`.

**Expected:** both versions return the latest ledger. **Observed:** 16.0.1 throws
`XDR Read Error: unknown StellarValueType member for value 3`; 17.5.0 works. `getEvents` fails the same way, so an
indexer built on the tested SDK does not run at all.

### 4. `buildFeatures` takes raw CLI args, not feature names

**Severity:** Medium

1. In `caatinga.config.ts`, set `buildFeatures: ["v2"]` on the contract.
2. `npx ctg upgrade oracle --network testnet --source deployer`

**Expected:** a build with `--features v2`, as `docs/config.md` describes the field ("Cargo features passed to
`stellar contract build`"). **Observed:** `CAATINGA_BUILD_FAILED: unexpected argument 'v2'`. The working form is
`buildFeatures: ["--features", "v2"]`, shown only in `config.schema.test.ts`.

### 5. No API to watch artifacts from a long-running backend

**Severity:** Medium (design time, not a bug)

1. List the exports of `@caatinga/core` and `@caatinga/client`.

**Expected:** a helper that tells a running process when `caatinga.artifacts.json` changes. **Observed:** there is
none, and `@caatinga/client` excludes backend signing. Juazeiro builds it from `readArtifacts` + `fs.watch`
([`src/artifacts.ts`](../src/artifacts.ts)).

### 6. `ctg upgrade` changes the ledger before it rewrites the artifacts

**Severity:** Medium (no Caatinga bug, but an undocumented window that breaks naive backends). Reported upstream as [Dione-b/caatinga#411](https://github.com/Dione-b/caatinga/issues/411).

1. Start a service that reads `caatinga.artifacts.json` and checks the on-chain WASM hash, e.g. `npm start` here.
2. In another terminal: `npx ctg upgrade oracle --network testnet --source deployer`
3. Watch the service log.

**Expected:** the docs say in what order the ledger and the artifacts change. **Observed:** the on-chain WASM changes
first and the artifacts about 1 s later (`13:49:56 WRITES PAUSED: on-chain WASM differs` →
`13:49:57 artifact changed`, [`upgrade-while-running.log`](evidence/upgrade-while-running.log)). In
`@caatinga/core`, `upgradeContractInPlace` uploads the WASM, invokes `upgrade`, then calls `writeArtifacts`. During
that window, artifacts describe an interface the contract no longer has.

### 7. `history[]` repeats the current contract ID after an in-place upgrade

**Severity:** Low (consistent with the spec). Reported upstream as [Dione-b/caatinga#412](https://github.com/Dione-b/caatinga/issues/412).

1. `npx ctg upgrade oracle --network testnet --source deployer`
2. `jq '.networks.testnet.contracts.oracle | [.contractId] + [.history[].contractId]' caatinga.artifacts.json`

**Observed:** the current `contractId` appears again in `history[]`, so a consumer that lists the lineage has to
dedupe (`lineageContractIds()` in [`src/artifacts.ts`](../src/artifacts.ts)).

### 8. `doctor` reports `bindings unknown` on a backend-only project

**Severity:** Low, but it breaks `--strict`. Reported upstream as [Dione-b/caatinga#413](https://github.com/Dione-b/caatinga/issues/413).

1. Use a config with no `frontend` section (this repo), deploy once.
2. `npx ctg doctor --network testnet --source deployer`
3. `npx ctg doctor --network testnet --source deployer --strict-bindings; echo $?`

**Expected:** bindings reported as "skipped" when no frontend is configured. **Observed:** step 2 prints
`✗ oracle — bindings unknown (frontend bindings are not configured)` and suggests adding a frontend; step 3 exits
with `1` (`Strict: bindings that are not fresh (stale, missing, or unknown) block readiness`), so a backend-only
project cannot use `ctg doctor --strict` as a CI gate. For Juazeiro this result is expected and harmless: the
service never uses generated bindings.

### 9. `deploy --upgrade` ships a stale WASM after a `buildFeatures` change

**Severity:** High (wrong code deployed, reported as success). Reported upstream as [Dione-b/caatinga#414](https://github.com/Dione-b/caatinga/issues/414).

1. Set `buildFeatures: ["--features", "v2"]` and run `npx ctg build oracle`.
2. Set `buildFeatures: []` (do not touch `src/`).
3. `npx ctg deploy oracle --network testnet --source deployer --upgrade`
4. `stellar contract invoke --id <new id> --network testnet --source deployer -- version`

**Expected:** a v1 build is deployed, or at least a warning that the WASM predates the config. **Observed:** no
rebuild and no warning; step 4 returns `2` (`CDH7AO…WADE`, tx
[`0257a8e1…9931`](https://stellar.expert/explorer/testnet/tx/0257a8e1de038f86c57f9df4e91912167b8f48c41b5bd2969c7c55f5a6599931)).
The stale-WASM check compares only `src/` mtimes with the WASM, so a config-only change is not caught.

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
