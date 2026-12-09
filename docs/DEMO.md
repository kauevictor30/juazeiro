# Demo video script (max. 3 min)

Goal: show the four things the bounty asks for in under 3 minutes: **deploy through Caatinga**,
**contract IDs resolved from artifacts**, **the service keeps running through an upgrade**, and **failure handling**.

The submitted video is a real run on testnet. Every line on screen is the actual output of the commands below
([`evidence/demo-recording.log`](evidence/demo-recording.log)). Long idle waits (compiling, ledger close) are sped up 8×
and marked on screen.

## Preparation (before recording, not in the video)

The current contract already runs v2. To show the v1 → v2 upgrade from the start, create a fresh v1 instance:

```bash
# caatinga.config.ts → buildFeatures: []
npx ctg build oracle            # required: deploy does not rebuild on its own (friction log #9)
npx ctg deploy oracle --network testnet --source deployer --upgrade
```

Use a fresh database (`JUAZEIRO_DB=/tmp/demo.db`) so the indexer starts clean.

Lay the terminal out in **3 panes**:

| Pane | Content |
| --- | --- |
| A (large, left) | service logs |
| B (top right) | `ctg` commands, later the flaky RPC proxy |
| C (bottom right) | `curl` against the API |

Use the `mock` price feed with 10 s rounds, so the video does not depend on CoinGecko's rate limit (HTTP 429)
and there is always movement on screen. Say so in the narration: it is honest and shows you know the problem.

## Script

### 0:00 – 0:20 · The problem
**Screen:** title card.
**Say:** "Caatinga handles deploys and artifacts, and its own docs say its scope ends at the resolved contract ID.
A backend that runs 24/7 has to survive when that contract changes. That's Juazeiro."

### 0:20 – 0:45 · Starting the service
**Pane C:** `jq '.networks.testnet.contracts.oracle | {contractId, wasmHash}' caatinga.artifacts.json`
**Pane A:**
```bash
JUAZEIRO_SIGNER_IDENTITY=backend-server JUAZEIRO_PRICE_SOURCE=mock \
  JUAZEIRO_ROUND_MS=10000 JUAZEIRO_GUARD_INTERVAL_MS=1000 npm start
```
**Show:** `[artifacts] loaded` with the contract ID, `WRITES ENABLED`, `queued → signed + persisted → confirmed`.
**Say:** "No contract ID lives in the code. The service reads the artifacts file with Caatinga's own readArtifacts, which validates the schema."

### 0:45 – 1:30 · In-place upgrade while running ⭐
**Pane B:** switch to `buildFeatures: ["--features", "v2"]`, then
```bash
npx ctg build oracle
npx ctg upgrade oracle --network testnet --source deployer
```
**Show in pane A** (the key moment of the video, keep it on screen):
```
WRITES PAUSED: on-chain WASM differs from artifacts
artifact changed — hot-swapping without restart  wasmHash a1222b… -> 5cce7f…
WRITES ENABLED: ledger matches artifacts
```
**Pane C:** `curl -s localhost:8790/v1/prices/latest | jq` → `"payload_version": 2`, same contract ID
**Say:** "ctg upgrade swaps the WASM on-chain before it rewrites the artifacts. In that window the Upgrade Guard sees
that the ledger hash no longer matches the artifacts and pauses writes only. Once the artifacts catch up, it resumes on its own. No restart."

### 1:30 – 2:00 · Redeploy: the ID changes
**Pane B:**
```bash
npx ctg deploy oracle --network testnet --source deployer --upgrade
```
**Pane A:** `contractId <old> -> <new>`, `following lineage of N contract id(s)`, the next round already goes to the new ID.
**Pane C:** `curl -s localhost:8790/v1/lineage | jq -c '.members[]'`
**Say:** "With a new contract ID, the service switches by itself, and the indexer follows the whole lineage from the
artifact's history. The price series does not break."

### 2:00 – 2:45 · Failures
1. **Flaky RPC:** `npm run flaky-rpc` + `curl "localhost:8799/__flaky?rate=0.5"` → `simulate retry 1 in 392ms` … `confirmed`.
2. **RPC down:** `curl localhost:8799/__down` → `curl localhost:8790/health` shows `"writes": "paused", "reads": "enabled"`. Then `__up`, and the backlog drains by itself.
3. **Crash between signing and sending:** `JUAZEIRO_FAULT_CRASH_AFTER_SIGN=1 npm start` → the process dies. Restart and show `recovering … unfinished job(s)` → `resending the SAME envelope` → `confirmed` **with the same hash**.

**Say:** "Three layers of idempotency: the key in the database, the signed envelope stored before sending, and the
contract itself, which rejects a repeated round. A crash never produces a duplicate transaction."

### 2:45 – 3:00 · Wrap-up
**Screen:** summary card.
**Say:** "I hit nine friction points, and the biggest is that the SDK version Caatinga marks as tested cannot read the
current testnet. It's all in the friction log. Repository in the description."

## Recording tips

- Terminal font at **16 px or larger**: judges may watch on a phone.
- Keep the default colored log format; `PAUSED` in yellow stands out on its own.
- Rehearse the upgrade once. `ctg build` takes a while, so cut or speed up the wait.
- If you go over 3 min, trim the failure section down to the crash only: it is the strongest idempotency proof.
