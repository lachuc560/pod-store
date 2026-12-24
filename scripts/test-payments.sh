#!/usr/bin/env bash
# Runs the card and PayPal checkout end to end against local stand-ins for both providers.
# Isolated: its own database (a copy of the dev one), Redis database, ports and build folder.
# Usage: scripts/test-payments.sh [--keep]   (--keep leaves the servers up for debugging)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NODE_ROOT="$ROOT"
command -v cygpath >/dev/null 2>&1 && NODE_ROOT="$(cygpath -m "$ROOT")"
LOG="$ROOT/logs/payments"; mkdir -p "$LOG"
KEEP="${1:-}"
# Other projects on this machine use nearby ports, so take the first free one from each start.
free_port() { local p="$1"; while lsof -nP -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1; do p=$((p + 1)); done; echo "$p"; }
FAKE_PAYMENTS_PORT="$(free_port 59190)"; export FAKE_PAYMENTS_PORT
BACKEND_PORT="$(free_port 59110)"; WORKER_PORT="$(free_port $((BACKEND_PORT + 1)))"; SF_PORT="$(free_port 58010)"
# Order numbers repeat in the copied database: keep these emails apart from the dev ones.
export MAIL_LOG_DIR="$LOG/mail"; rm -rf "$MAIL_LOG_DIR"; mkdir -p "$MAIL_LOG_DIR"
DB=podstore_payments_test
PG() { docker exec -i podstore-postgres-1 psql -U podstore -d "$1" -v ON_ERROR_STOP=1 -qAt; }
# Test-only values. Built here so no key-shaped string is committed.
export STRIPE_WEBHOOK_SECRET="whsec""_$(openssl rand -hex 16)"
export PAYPAL_WEBHOOK_ID="WH_TEST_$(openssl rand -hex 8)"
STRIPE_SECRET="sk""_test_$(openssl rand -hex 12)"
STRIPE_PUBLIC="pk""_test_$(openssl rand -hex 12)"
PIDS=()
cleanup() {
  [ "$KEEP" = "--keep" ] && { echo "INFO  servers left running: ${PIDS[*]}"; return; }
  [ -f "$LOG/worker.pid" ] && PIDS+=("$(cat "$LOG/worker.pid")") && rm -f "$LOG/worker.pid"
  for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill "$p" 2>/dev/null || true; done
  sleep 1
  for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill -9 "$p" 2>/dev/null || true; done
  echo "drop database if exists $DB with (force)" | PG postgres || true
}
trap cleanup EXIT

echo "INFO  copying the dev database to $DB"
printf 'drop database if exists %s with (force);\ncreate database %s;\n' "$DB" "$DB" | PG postgres
docker exec podstore-postgres-1 sh -c "pg_dump -U podstore podstore | psql -U podstore -d $DB -q -v ON_ERROR_STOP=1" >"$LOG/copy.log" 2>&1
docker exec podstore-redis-1 redis-cli -n 5 flushdb >/dev/null

FAKE_PAYMENTS_BACKEND="http://localhost:$BACKEND_PORT" node "$ROOT/scripts/testing/fake-payments.mjs" >"$LOG/fake.log" 2>&1 &
PIDS+=($!)

DEV_DB_URL="$(grep '^DATABASE_URL=' "$ROOT/apps/backend/.env" | cut -d= -f2-)"
DEV_REDIS_URL="$(grep '^REDIS_URL=' "$ROOT/apps/backend/.env" | cut -d= -f2-)"
(
  cd "$ROOT/apps/backend"
  export DATABASE_URL="${DEV_DB_URL%/*}/$DB" REDIS_URL="${DEV_REDIS_URL%/}/5"
  export STRIPE_API_KEY="$STRIPE_SECRET" STRIPE_PUBLISHABLE_KEY="$STRIPE_PUBLIC"
  export PAYPAL_CLIENT_ID=fake-client PAYPAL_CLIENT_SECRET=fake-secret PAYPAL_API_BASE_URL="http://localhost:$FAKE_PAYMENTS_PORT"
  export STORE_URL="http://localhost:$SF_PORT" STOREFRONT_URL="http://localhost:$SF_PORT" STORE_CORS="http://localhost:$SF_PORT"
  export MEDUSA_DISABLE_ADMIN=true NODE_ENV=development NODE_OPTIONS="--require $NODE_ROOT/scripts/testing/stripe-redirect.cjs"
  export BACKEND_PORT
  # logs/*.env is git-ignored; lets scripts/testing/restart-payments-backend.sh reuse it.
  { for v in DATABASE_URL REDIS_URL STRIPE_API_KEY STRIPE_PUBLISHABLE_KEY STRIPE_WEBHOOK_SECRET PAYPAL_CLIENT_ID \
      PAYPAL_CLIENT_SECRET PAYPAL_API_BASE_URL PAYPAL_WEBHOOK_ID STORE_URL STOREFRONT_URL STORE_CORS MEDUSA_DISABLE_ADMIN NODE_ENV \
      NODE_OPTIONS FAKE_PAYMENTS_PORT BACKEND_PORT MAIL_LOG_DIR; do printf '%s=%q\n' "$v" "${!v}"; done; } >"$LOG/backend.env"
  chmod 600 "$LOG/backend.env"
  # Same step scripts/deploy.sh runs: links the configured providers to the US region.
  ./node_modules/.bin/medusa exec ./src/scripts/seed-checkout.ts
  # Two processes, as in production: the server answers shoppers, the worker runs events and jobs.
  MEDUSA_WORKER_MODE=worker ./node_modules/.bin/medusa start -p "$WORKER_PORT" >"$LOG/worker.log" 2>&1 &
  echo $! >"$LOG/worker.pid"
  MEDUSA_WORKER_MODE=server exec ./node_modules/.bin/medusa start -p "$BACKEND_PORT"
) >"$LOG/backend.log" 2>&1 </dev/null &
PIDS+=($!)

if [ "${PAYMENTS_SKIP_BUILD:-}" != "1" ]; then
  echo "INFO  building the storefront"
  # Next adds the extra build folder to tsconfig.json; keep the project's own file.
  cp "$ROOT/apps/storefront/tsconfig.json" "$LOG/tsconfig.before.json"
  (cd "$ROOT/apps/storefront" && NEXT_DIST_DIR=.next-payments ./node_modules/.bin/next build) >"$LOG/build.log" 2>&1 || { tail -30 "$LOG/build.log"; exit 1; }
  cp "$LOG/tsconfig.before.json" "$ROOT/apps/storefront/tsconfig.json"
fi
(
  cd "$ROOT/apps/storefront"
  export NEXT_DIST_DIR=.next-payments MEDUSA_BACKEND_URL="http://localhost:$BACKEND_PORT" STORE_URL="http://localhost:$SF_PORT"
  exec ./node_modules/.bin/next start -p "$SF_PORT"
) >"$LOG/storefront.log" 2>&1 </dev/null &
PIDS+=($!)

for url in "http://localhost:$FAKE_PAYMENTS_PORT/health" "http://localhost:$BACKEND_PORT/health" "http://localhost:$WORKER_PORT/health" "http://localhost:$SF_PORT/health"; do
  ok=0
  for _ in $(seq 1 180); do
    [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$url" || true)" = 200 ] && { ok=1; break; }
    sleep 1
  done
  [ "$ok" = 1 ] || { echo "FAIL  $url did not start (see $LOG)"; exit 1; }
done

echo "INFO  running payment tests"
cd "$ROOT/apps/storefront"
STOREFRONT_URL="http://localhost:$SF_PORT" FAKE_PAYMENTS_URL="http://localhost:$FAKE_PAYMENTS_PORT" PAYMENTS_DB="$DB" \
  ./node_modules/.bin/playwright test --config playwright.payments.config.ts ${PAYMENTS_GREP:+--grep "$PAYMENTS_GREP"}
