#!/usr/bin/env bash
# Uptime and readiness monitor for POD Store.
# Checks storefront /health, /ready, home /, and backend /health + /ready.
# Suitable for cron, systemd timers, or external monitoring runners.
set -euo pipefail

BASE_URL=""
STOREFRONT_URL=""
BACKEND_URL=""
INSECURE=0
JSON_OUT=0
TIMEOUT_SEC=8
WEBHOOK_URL="${UPTIME_WEBHOOK_URL:-}"

usage() {
  cat <<'EOF'
Usage: scripts/uptime-check.sh [options]
  --base-url <url>         Proxy origin (e.g. https://shop.example.com or https://localhost:58443)
  --storefront-url <url>   Direct storefront URL (defaults to --base-url or http://localhost:58000)
  --backend-url <url>      Direct backend URL (defaults to --base-url/backend or http://localhost:59000)
  --insecure               Accept self-signed TLS certificates (for local prod-local.sh testing)
  --timeout <sec>          Per-request timeout in seconds (default: 8)
  --json                   Print machine-readable JSON summary
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --base-url) BASE_URL="${2%/}"; shift 2 ;;
    --storefront-url) STOREFRONT_URL="${2%/}"; shift 2 ;;
    --backend-url) BACKEND_URL="${2%/}"; shift 2 ;;
    --insecure) INSECURE=1; shift ;;
    --timeout) TIMEOUT_SEC="$2"; shift 2 ;;
    --json) JSON_OUT=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 1 ;;
  esac
done

if [ -n "$BASE_URL" ]; then
  STOREFRONT_URL="${STOREFRONT_URL:-$BASE_URL}"
  BACKEND_URL="${BACKEND_URL:-$BASE_URL/backend}"
else
  STOREFRONT_URL="${STOREFRONT_URL:-http://localhost:58000}"
  BACKEND_URL="${BACKEND_URL:-http://localhost:59000}"
fi

CURL_FLAGS=(-sS --max-time "$TIMEOUT_SEC")
if [ "$INSECURE" = "1" ]; then
  CURL_FLAGS+=(-k)
fi

FAIL=0
RESULTS_JSON=()

check_endpoint() {
  local name="$1"
  local url="$2"
  local expect_sub="${3:-}"
  local tmp_body
  tmp_body="$(mktemp)"
  local start_ms end_ms elapsed_ms code ok
  start_ms="$(node -e 'console.log(Date.now())')"
  code="$(curl "${CURL_FLAGS[@]}" -o "$tmp_body" -w '%{http_code}' "$url" 2>/dev/null || echo "000")"
  end_ms="$(node -e 'console.log(Date.now())')"
  elapsed_ms=$((end_ms - start_ms))
  ok=0
  if [ "$code" = "200" ]; then
    if [ -z "$expect_sub" ] || grep -q "$expect_sub" "$tmp_body"; then
      ok=1
    fi
  fi
  rm -f "$tmp_body"

  if [ "$ok" = "1" ]; then
    [ "$JSON_OUT" = "1" ] || echo "OK    $name ($url) HTTP=$code ${elapsed_ms}ms"
    RESULTS_JSON+=("{\"name\":\"$name\",\"url\":\"$url\",\"ok\":true,\"http_status\":$code,\"latency_ms\":$elapsed_ms}")
  else
    FAIL=1
    [ "$JSON_OUT" = "1" ] || echo "FAIL  $name ($url) HTTP=$code ${elapsed_ms}ms" >&2
    RESULTS_JSON+=("{\"name\":\"$name\",\"url\":\"$url\",\"ok\":false,\"http_status\":$code,\"latency_ms\":$elapsed_ms}")
  fi
}

check_endpoint "storefront_health" "${STOREFRONT_URL}/health" '"ok":true'
check_endpoint "storefront_ready" "${STOREFRONT_URL}/ready" '"ok":true'
check_endpoint "storefront_home" "${STOREFRONT_URL}/" "USD"
check_endpoint "backend_health" "${BACKEND_URL}/health" ""
check_endpoint "backend_ready" "${BACKEND_URL}/ready" '"ok":true'

NOW_ISO="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
JOINED="$(IFS=,; echo "${RESULTS_JSON[*]}")"
SUMMARY_JSON="{\"timestamp\":\"$NOW_ISO\",\"ok\":$([ "$FAIL" = "0" ] && echo true || echo false),\"checks\":[$JOINED]}"

if [ "$JSON_OUT" = "1" ]; then
  echo "$SUMMARY_JSON"
fi

if [ "$FAIL" != "0" ] && [ -n "$WEBHOOK_URL" ]; then
  curl -sS --max-time 5 -X POST -H "Content-Type: application/json" -d "$SUMMARY_JSON" "$WEBHOOK_URL" >/dev/null 2>&1 || true
fi

if [ "$FAIL" = "0" ]; then
  [ "$JSON_OUT" = "1" ] || echo "UPTIME: PASS"
  exit 0
else
  [ "$JSON_OUT" = "1" ] || echo "UPTIME: FAIL" >&2
  exit 1
fi
