#!/usr/bin/env bash
# Debug helper: restarts only the backend of a `test-payments.sh --keep` run, with its environment.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ENV_FILE="$ROOT/logs/payments/backend.env"
[ -f "$ENV_FILE" ] || { echo "FAIL  no $ENV_FILE, start with test-payments.sh --keep"; exit 1; }
set -a; . "$ENV_FILE"; set +a
kill "$(lsof -t -nP -iTCP:"$BACKEND_PORT" -sTCP:LISTEN)"; sleep 3
cd "$ROOT/apps/backend"
nohup ./node_modules/.bin/medusa start -p "$BACKEND_PORT" >"$ROOT/logs/payments/backend.log" 2>&1 </dev/null &
until [ "$(curl -s -o /dev/null -w '%{http_code}' http://localhost:$BACKEND_PORT/health)" = 200 ]; do sleep 1; done
echo OK
