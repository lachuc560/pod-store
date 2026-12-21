#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOG_DIR="$ROOT/logs"
mkdir -p "$LOG_DIR"

# Stop any previously started app servers before starting fresh ones.
bash "$ROOT/scripts/dev-down.sh" >/dev/null 2>&1 || true

echo "INFO  starting Docker infrastructure services..."
docker compose -f "$ROOT/infra/docker-compose.yml" up -d --wait

for svc in postgres redis meilisearch; do
  st=""
  for _ in $(seq 1 30); do
    st="$(docker compose -f "$ROOT/infra/docker-compose.yml" ps --format '{{.Service}} {{.Health}}' 2>/dev/null | awk -v s="$svc" '$1==s{print $2}')"
    if [ "$st" = "healthy" ]; then
      break
    fi
    sleep 1
  done
  if [ "$st" != "healthy" ]; then
    echo "FAIL  docker service $svc is '${st:-absent}'" >&2
    exit 1
  fi
done
echo "OK    Docker services healthy (postgres, redis, meilisearch)"

echo "INFO  starting backend on port 59000..."
(
  cd "$ROOT/apps/backend"
  exec nohup ./node_modules/.bin/medusa develop -p 59000
) >"$LOG_DIR/backend.log" 2>&1 </dev/null &
BACKEND_PID=$!
echo "$BACKEND_PID" >"$LOG_DIR/backend.pid"

echo "INFO  starting storefront on port 58000..."
if [ -f "$ROOT/apps/storefront/.next/BUILD_ID" ]; then
  (
    cd "$ROOT/apps/storefront"
    exec nohup ./node_modules/.bin/next start -p 58000
  ) >"$LOG_DIR/storefront.log" 2>&1 </dev/null &
else
  (
    cd "$ROOT/apps/storefront"
    exec nohup ./node_modules/.bin/next dev -p 58000
  ) >"$LOG_DIR/storefront.log" 2>&1 </dev/null &
fi
STOREFRONT_PID=$!
echo "$STOREFRONT_PID" >"$LOG_DIR/storefront.pid"

wait_http() {
  local name="$1"
  local url="$2"
  local pid="$3"
  local code=""
  for _ in $(seq 1 60); do
    if ! kill -0 "$pid" 2>/dev/null; then
      echo "FAIL  $name (pid $pid) exited early. Check $LOG_DIR/${name}.log" >&2
      return 1
    fi
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$url" || true)"
    if [ "$code" = "200" ]; then
      echo "OK    $name ready at $url (pid $pid)"
      return 0
    fi
    sleep 1
  done
  echo "FAIL  $name timed out waiting for $url (last HTTP ${code:-none})" >&2
  return 1
}

wait_http "backend" "http://localhost:59000/health" "$BACKEND_PID"
wait_http "storefront" "http://localhost:58000/" "$STOREFRONT_PID"
