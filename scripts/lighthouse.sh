#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LH_DIR="$ROOT/logs/lighthouse"
PORT=58110
# Next listens on NEXT_PORT; a Caddy container on PORT serves it like production:
# HTTPS with HTTP/2 (infra/Caddyfile `protocols h1 h2`), gzip 9, Next compression off.
# Measuring over plain HTTP/1.1 made Lighthouse open a fresh connection per script, which
# production browsers never see (see AGENTS.md "Lesson from the Opus pass").
NEXT_PORT=58111
BASE="https://localhost:${PORT}"
SERVER_PID=""
PROXY_NAME="podstore-lighthouse-proxy"

mkdir -p "$LH_DIR"

cleanup() {
  if [ -n "$SERVER_PID" ] && kill -0 "$SERVER_PID" 2>/dev/null; then
    kill "$SERVER_PID" 2>/dev/null || true
    for _ in $(seq 1 20); do
      kill -0 "$SERVER_PID" 2>/dev/null || break
      sleep 0.25
    done
    kill -9 "$SERVER_PID" 2>/dev/null || true
  fi
}
cleanup_all() {
  docker rm -f "$PROXY_NAME" >/dev/null 2>&1 || true
  cleanup
}
trap cleanup_all EXIT

CHROME_PATH="$(node -e "const { chromium } = require('$ROOT/apps/storefront/node_modules/@playwright/test'); console.log(chromium.executablePath())")"
if [ -z "$CHROME_PATH" ] || [ ! -x "$CHROME_PATH" ]; then
  echo "FAIL  Chromium executable not found for Lighthouse" >&2
  exit 1
fi
export CHROME_PATH

echo "INFO  building storefront in production mode..."
(
  cd "$ROOT/apps/storefront"
  NODE_ENV=production pnpm run build
)

echo "INFO  starting production storefront on port ${PORT}..."
(
  cd "$ROOT/apps/storefront"
  HOSTNAME=0.0.0.0 NODE_ENV=production NEXT_COMPRESS=0 exec ./node_modules/.bin/next start -p "$NEXT_PORT"
) >"$LH_DIR/server.log" 2>&1 </dev/null &
SERVER_PID=$!

docker rm -f "$PROXY_NAME" >/dev/null 2>&1 || true
printf '{\n\tauto_https disable_redirects\n\tservers {\n\t\tprotocols h1 h2\n\t}\n}\nlocalhost {\n\ttls internal\n\tencode {\n\t\tgzip 9\n\t}\n\treverse_proxy host.docker.internal:%s\n}\n' "$NEXT_PORT" >"$LH_DIR/Caddyfile"
docker run -d --rm --name "$PROXY_NAME" --add-host=host.docker.internal:host-gateway -p "${PORT}:443" \
  -v "$LH_DIR/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2-alpine >/dev/null

READY=0
for _ in $(seq 1 60); do
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    echo "FAIL  storefront on port ${PORT} exited early (see $LH_DIR/server.log)" >&2
    exit 1
  fi
  code="$(curl -ks -o /dev/null -w '%{http_code}' --max-time 3 "${BASE}/" || true)"
  if [ "$code" = "200" ]; then
    READY=1
    break
  fi
  sleep 1
done
if [ "$READY" != "1" ]; then
  echo "FAIL  storefront on port ${PORT} did not become ready" >&2
  exit 1
fi

PRODUCT_PATH="$(curl -kfsS "${BASE}/shop/ornament" | grep -oE 'href="/[a-z0-9-]+-p[A-Za-z0-9_]+"' | head -1 | cut -d'"' -f2)"
if [ -z "$PRODUCT_PATH" ]; then
  echo "FAIL  could not find a product link on ${BASE}/shop/ornament" >&2
  exit 1
fi

# Warm up pages and AVIF/WebP image cache once before measuring
curl -kfsS "${BASE}/" >/dev/null
curl -kfsS "${BASE}/shop/mug" >/dev/null
curl -kfsS "${BASE}${PRODUCT_PATH}" >/dev/null

run_lh() {
  local name="$1"
  local url="$2"
  local out="$LH_DIR/${name}.json"
  echo "INFO  running Lighthouse mobile audit on ${url}..."
  "$ROOT/node_modules/.bin/lighthouse" "$url" \
    --output=json \
    --output-path="$out" \
    --only-categories=performance \
    --emulated-form-factor=mobile \
    --throttling-method=simulate \
    --chrome-flags="--headless=new --ignore-certificate-errors --no-sandbox --disable-gpu --disable-dev-shm-usage" \
    --quiet
}

# Three runs per page, keep the median-LCP report (Lighthouse's own guidance for variance).
# With an image as LCP, simulated LCP swings about 150 ms run to run on the same build
# depending on whether the framework script starts before or after the first paint.
run_median() {
  local name="$1" url="$2"
  for i in 1 2 3; do run_lh "${name}-run${i}" "$url"; done
  python3 - "$LH_DIR" "$name" <<'PY'
import json, shutil, sys, os
d, name = sys.argv[1], sys.argv[2]
runs = []
for i in (1, 2, 3):
    p = os.path.join(d, f"{name}-run{i}.json")
    lcp = json.load(open(p))["audits"]["largest-contentful-paint"]["numericValue"]
    runs.append((lcp, p))
runs.sort()
print(f"INFO  {name} LCP runs: {', '.join(str(round(r[0])) for r in runs)} (median kept)")
shutil.copyfile(runs[1][1], os.path.join(d, f"{name}.json"))
PY
}

run_median "home" "${BASE}/"
run_median "listing" "${BASE}/shop/mug"
run_median "product" "${BASE}${PRODUCT_PATH}"

# Parse real Lighthouse JSONs and enforce budgets:
# perf >= 85, LCP <= 2500ms, CLS <= 0.1, product page total client JS <= 180 KB gzip
python3 - "$LH_DIR" "$PRODUCT_PATH" <<'PY'
import json, os, sys

lh_dir = sys.argv[1]
product_path = sys.argv[2]

entries = [
    ("/", os.path.join(lh_dir, "home.json")),
    ("/shop/mug", os.path.join(lh_dir, "listing.json")),
    (product_path, os.path.join(lh_dir, "product.json")),
]

summary = []
failed = False

for page_path, json_path in entries:
    with open(json_path, "r", encoding="utf-8") as f:
        report = json.load(f)

    perf_score = round((report.get("categories", {}).get("performance", {}).get("score") or 0) * 100)
    audits = report.get("audits", {})
    lcp_ms = round(audits.get("largest-contentful-paint", {}).get("numericValue") or 0)
    cls_val = round(float(audits.get("cumulative-layout-shift", {}).get("numericValue") or 0), 4)

    # Calculate total client JS transfer size (gzip/brotli over the wire) from network-requests audit
    net_items = audits.get("network-requests", {}).get("details", {}).get("items", [])
    js_transfer_bytes = 0
    for item in net_items:
        if item.get("resourceType") == "Script":
            js_transfer_bytes += int(item.get("transferSize") or 0)
    js_kb = round(js_transfer_bytes / 1024, 1)

    row = {
        "page": page_path,
        "performance": perf_score,
        "lcp_ms": lcp_ms,
        "cls": cls_val,
        "js_transfer_kb": js_kb,
    }
    summary.append(row)
    print(f"INFO  {page_path}: performance={perf_score} lcp_ms={lcp_ms} cls={cls_val} js_transfer_kb={js_kb}")

    if perf_score < 85:
        print(f"FAIL  {page_path} performance {perf_score} < 85")
        failed = True
    if lcp_ms > 2500:
        print(f"FAIL  {page_path} LCP {lcp_ms}ms > 2500ms")
        failed = True
    if cls_val > 0.1:
        print(f"FAIL  {page_path} CLS {cls_val} > 0.1")
        failed = True
    if page_path == product_path and js_kb > 180.0:
        print(f"FAIL  {page_path} client JS {js_kb} KB > 180 KB gzip")
        failed = True

summary_path = os.path.join(lh_dir, "summary.json")
with open(summary_path, "w", encoding="utf-8") as f:
    json.dump(summary, f, indent=2)

print(f"INFO  wrote {summary_path}")
sys.exit(1 if failed else 0)
PY
