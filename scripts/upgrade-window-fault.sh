#!/usr/bin/env bash
# Fault injection INSIDE the upgrade window, on testnet.
#
# 1. deploy a fresh v1 (`ctg build` + `ctg deploy --upgrade`) and let the service write to it
# 2. crash the service right after it signs + persists a v1 envelope (before sending it)
# 3. take the RPC down, restart the service, run `ctg upgrade` to v2 while it is blind
# 4. make the RPC flaky (50%), then bring it back
# 5. the restarted service must finish the crashed round exactly once, on v2, with no restart
#
# Needs the `deployer` (admin) and `backend-server` (relayer) identities from the README.
# Prefixes: [S] service · [P] flaky RPC proxy · [B] this script and ctg.
set -euo pipefail
cd "$(dirname "$0")/.."

SRC=${CAATINGA_SOURCE:-deployer}
LOG=${1:-docs/evidence/upgrade-window-fault.log}
WORK=$(mktemp -d)
export JUAZEIRO_RPC_URL=http://localhost:8799
export JUAZEIRO_PRICE_SOURCE=mock
export JUAZEIRO_ROUND_MS=10000
export JUAZEIRO_DB=$WORK/juazeiro.db
export JUAZEIRO_SIGNER_IDENTITY=${JUAZEIRO_SIGNER_IDENTITY:-backend-server}

: >"$LOG"
say() { echo "[B] $(date -u +%T) # $*" | tee -a "$LOG"; }
run() { echo "[B] \$ $*" | tee -a "$LOG"; "$@" 2>&1 | sed -u 's/^/[B] /' | tee -a "$LOG"; }
features() { sed -i -E "s/buildFeatures: \[[^]]*\]/buildFeatures: $1/" caatinga.config.ts; }
# The service runs in the foreground (crash run) or in the background with its PID in $SVC.
# Colors are stripped so the log reads cleanly on GitHub.
service() { node --import tsx src/main.ts > >(sed -u -e 's/\x1b\[[0-9;]*m//g' -e 's/^/[S] /' >>"$LOG") 2>&1; }
service_bg() { node --import tsx src/main.ts > >(sed -u -e 's/\x1b\[[0-9;]*m//g' -e 's/^/[S] /' >>"$LOG") 2>&1 & SVC=$!; }
wait_for() { # wait_for <regex> <seconds>
  for _ in $(seq "$2"); do grep -qE "$1" "$LOG" && return 0; sleep 1; done
  say "timed out waiting for /$1/"; return 1
}
SVC=""; PROXY=""
stop_service() { [ -n "$SVC" ] && kill -TERM "$SVC" 2>/dev/null && wait "$SVC" 2>/dev/null; SVC=""; }
cleanup() { stop_service || true; [ -n "$PROXY" ] && kill "$PROXY" 2>/dev/null; features '["--features", "v2"]'; }
trap cleanup EXIT

say "step 1: fresh v1 contract"
features '[]'
run npx ctg build oracle
run npx ctg deploy oracle --network testnet --source "$SRC" --upgrade

node --import tsx scripts/flaky-rpc.ts > >(sed -u 's/^/[P] /' >>"$LOG") 2>&1 & PROXY=$!
sleep 2
service_bg
wait_for '\[S\].*confirmed' 90
say "v1 is being written. step 2: crash right after signing the next round"
stop_service || true; sleep 1

JUAZEIRO_FAULT_CRASH_AFTER_SIGN=1 service || true
CRASHED=$(grep -oE 'round:[0-9]+ signed \+ persisted' "$LOG" | tail -1 | cut -d' ' -f1)
say "service crashed with $CRASHED signed for v1 but never sent"

say "step 3: RPC down, restart the service, upgrade to v2 while it is blind"
curl -s localhost:8799/__down >/dev/null
service_bg
features '["--features", "v2"]'
run npx ctg upgrade oracle --network testnet --source "$SRC"

say "step 4: RPC flaky (50%) for 8 s, then back up"
curl -s "localhost:8799/__flaky?rate=0.5" >/dev/null; sleep 8
curl -s localhost:8799/__up >/dev/null

say "step 5: wait for $CRASHED to settle"
wait_for "\[S\].*$CRASHED (confirmed|already on-chain|failed permanently)" 120 || true
sleep 25
stop_service || true

say "jobs table (one row per round, so no duplicates are possible by key):"
node -e '
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
for (const r of db.prepare("SELECT idem_key, status, contract_id, tx_hash, attempts, last_error FROM jobs ORDER BY round").all())
  console.log(JSON.stringify(r));' "$JUAZEIRO_DB" | sed 's/^/[B] /' | tee -a "$LOG"
say "done; full log in $LOG"
