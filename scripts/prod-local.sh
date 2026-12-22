#!/usr/bin/env bash
# Builds and boots the isolated local production smoke stack (`podstore-prodlocal`) on
# ports 58080 (HTTP) and 58443 (HTTPS) by calling `scripts/deploy.sh`, then runs the full
# production smoke suite including admin IP allow/refuse checks, CSP/headers, startup guard
# refusal, checkout placeholder check, and manual-test refusal.
#
# F1 SAFETY GUARANTEES:
# - Uses its own Compose project name `podstore-prodlocal` (never `podstore-prod`),
#   its own named volumes, and its own generated env file (`logs/prod-local.env`).
# - Refuses to run if a Compose project named `podstore-prod` exists on this machine.
# - Refuses to run if `DOMAIN` in the env file is not `localhost`.
# - `down -v` is ONLY ever issued against `podstore-prodlocal`.
#
# Usage:
#   bash scripts/prod-local.sh         # deploy podstore-prodlocal via deploy.sh and run smoke tests
#   bash scripts/prod-local.sh down    # tear down podstore-prodlocal and its isolated volumes
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=scripts/lib/parse-env.sh
. "$ROOT/scripts/lib/parse-env.sh"

PROJECT_NAME="podstore-prodlocal"
COMPOSE_FILE="$ROOT/infra/docker-compose.prod.yml"
ENV_FILE="$ROOT/logs/prod-local.env"
mkdir -p "$ROOT/logs"

# F1: Refuse to run if a compose project named `podstore-prod` exists on this machine
assert_no_live_prod_project() {
  if docker ps -a --filter "label=com.docker.compose.project=podstore-prod" --format '{{.Names}}' 2>/dev/null | grep -q .; then
    echo "FAIL  refusing to run prod-local.sh: Compose project 'podstore-prod' exists on this machine!" >&2
    exit 1
  fi
  if docker volume ls --filter "label=com.docker.compose.project=podstore-prod" --format '{{.Name}}' 2>/dev/null | grep -q .; then
    echo "FAIL  refusing to run prod-local.sh: Compose volumes for 'podstore-prod' exist on this machine!" >&2
    exit 1
  fi
}

assert_env_is_localhost() {
  local file="$1"
  if [ -f "$file" ]; then
    local dom
    dom="$(
      (
        load_env_file_strict "$file"
        printf '%s' "${DOMAIN:-}"
      )
    )"
    if [ "$dom" != "localhost" ]; then
      echo "FAIL  refusing to run prod-local.sh: DOMAIN in $file is '${dom:-<unset>}' (must be 'localhost')" >&2
      exit 1
    fi
  fi
}

assert_no_live_prod_project

if [ "${1:-}" = "down" ]; then
  assert_env_is_localhost "$ENV_FILE"
  echo "INFO  stopping $PROJECT_NAME stack and removing its isolated volumes..."
  if [ -f "$ENV_FILE" ]; then
    docker compose -p "$PROJECT_NAME" -f "$COMPOSE_FILE" --env-file "$ENV_FILE" down -v --remove-orphans
    rm -f "$ENV_FILE"
  else
    docker compose -p "$PROJECT_NAME" -f "$COMPOSE_FILE" --env-file "$ROOT/infra/.env.prod.example" down -v --remove-orphans || true
  fi
  echo "PROD_LOCAL: DOWN"
  exit 0
fi

rand_hex() {
  openssl rand -hex 32
}

echo "INFO  cleaning any previous $PROJECT_NAME containers and volumes..."
if [ -f "$ENV_FILE" ]; then
  assert_env_is_localhost "$ENV_FILE"
  docker compose -p "$PROJECT_NAME" -f "$COMPOSE_FILE" --env-file "$ENV_FILE" down -v --remove-orphans >/dev/null 2>&1 || true
else
  docker compose -p "$PROJECT_NAME" -f "$COMPOSE_FILE" --env-file "$ROOT/infra/.env.prod.example" down -v --remove-orphans >/dev/null 2>&1 || true
fi

# Note on F21 admin allow-list for local smoke test:
# Docker Desktop for Mac forwards published ports via its host-side bridge gateway IP (typically 192.168.65.1
# or the compose bridge gateway *.0.1). We allow loopback + host gateway ONLY (never the compose container
# subnet), so host curl succeeds (200) while a second container on the compose network gets 403 WITHOUT X-Forwarded-For.
echo "INFO  generating isolated local env file ($ENV_FILE) with strong 64-hex random secrets..."
umask 077
cat > "$ENV_FILE" <<EOF
DOMAIN=localhost
ADMIN_DOMAIN=admin.localhost
ACME_EMAIL=ops@localhost
ADMIN_ALLOW_IPS=127.0.0.1 ::1 192.168.65.1/32
HTTP_PORT=58080
HTTPS_PORT=58443

STORE_NAME=POD Store
STORE_URL=https://localhost:58443
STOREFRONT_URL=https://localhost:58443
ADMIN_URL=https://admin.localhost:58443
MEDUSA_BACKEND_URL=https://localhost:58443
NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=pk_pending_seed
STORE_CORS=https://localhost:58443
ADMIN_CORS=https://admin.localhost:58443,https://localhost:58443
AUTH_CORS=https://admin.localhost:58443,https://localhost:58443

POSTGRES_USER=podstore_prodlocal
POSTGRES_PASSWORD=$(rand_hex)
POSTGRES_DB=podstore_prodlocal

REDIS_PASSWORD=$(rand_hex)

MEILI_MASTER_KEY=$(rand_hex)
MEILI_INDEX_KEY=$(rand_hex)
MEILI_SEARCH_KEY=$(rand_hex)

JWT_SECRET=$(rand_hex)
COOKIE_SECRET=$(rand_hex)
REVIEW_TOKEN_SECRET=$(rand_hex)
REVALIDATE_SECRET=$(rand_hex)
ASSET_SIGNING_SECRET=$(rand_hex)
ASSET_SIGNING_SECRET_PREVIOUS=
FULFIL_SIGNING_SECRET=$(rand_hex)
BFF_AUTH_SECRET=$(rand_hex)
TRUSTED_PROXY_CIDRS=

MEDUSA_ADMIN_EMAIL=admin@podstore.local
MEDUSA_ADMIN_PASSWORD=$(rand_hex)
MEDUSA_ADMIN_FIRST_NAME=Store
MEDUSA_ADMIN_LAST_NAME=Owner

DEMO_CATALOG=1
DEMO_DATA=0
ALLOW_DRY_FULFIL=1
ALLOW_PLACEHOLDER_TAX=1
ALLOW_PLACEHOLDER_COSTS=1
ALLOW_NO_LIVE_PAYMENTS=1
ALLOW_FILE_MAIL=1
ALLOW_LOCAL_MANUAL_TEST_PAYMENT=${ALLOW_LOCAL_MANUAL_TEST_PAYMENT:-0}

STRIPE_API_KEY=
STRIPE_PUBLISHABLE_KEY=
STRIPE_WEBHOOK_SECRET=
PAYPAL_CLIENT_ID=
PAYPAL_CLIENT_SECRET=
PAYPAL_WEBHOOK_ID=
PAYPAL_SANDBOX=false

STORAGE_PROVIDER=local
S3_BUCKET=
S3_REGION=us-east-1
S3_ENDPOINT=
S3_FILE_URL=
NEXT_PUBLIC_MEDIA_BASE_URL=
S3_AUTH_METHOD=access-key
S3_ACCESS_KEY_ID=
S3_SECRET_ACCESS_KEY=
S3_FORCE_PATH_STYLE=false
S3_DISABLE_ACL=false
S3_PREFIX=
S3_DOWNLOAD_DURATION_SEC=900

SMTP_HOST=
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=
SMTP_PASS=
SMTP_FROM=orders@podstore.local

FULFIL_SUBMISSIONS=active
PUBLIC_ASSET_BASE_URL=https://localhost:58443
MERCHIZE_API_BASE_URL=
MERCHIZE_API_KEY=
MERCHIZE_WEBHOOK_KEY=
MERCHIZE_ALLOW_UNVERIFIED=0

LOG_LEVEL=info
ERROR_REPORTER=none
EOF
chmod 600 "$ENV_FILE"
assert_env_is_localhost "$ENV_FILE"

dc() {
  local tag="latest"
  if [ -s "$ROOT/logs/deploy-${PROJECT_NAME}-current.tag" ]; then
    tag="$(tr -d '[:space:]' < "$ROOT/logs/deploy-${PROJECT_NAME}-current.tag")"
  fi
  IMAGE_TAG="$tag" docker compose -p "$PROJECT_NAME" -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"
}

# F19/F20: Run the exact same deploy.sh path used on a real server
echo "INFO  deploying $PROJECT_NAME via scripts/deploy.sh..."
bash "$ROOT/scripts/deploy.sh" deploy \
  --project "$PROJECT_NAME" \
  --compose-file "$COMPOSE_FILE" \
  --env-file "$ENV_FILE" \
  --skip-backup \
  --skip-smoke \
  --insecure

load_env_file_strict "$ENV_FILE"
PK="$NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY"

# Detect the exact gateway IP(s) that Docker uses when host traffic enters Caddy, and add ONLY those /32 (/128)
# (never any container IP on the subnet) so host curl is allowed and another container on the bridge is refused!
BRIDGE_GWS="$(docker network inspect "${PROJECT_NAME}_internal" --format '{{range .IPAM.Config}}{{if .Gateway}}{{.Gateway}} {{end}}{{end}}' 2>/dev/null || true)"
if [ -n "${BRIDGE_GWS// /}" ]; then
  node -e '
    const fs = require("fs");
    const [file, gwsRaw] = process.argv.slice(1);
    const gws = gwsRaw.trim().split(/\s+/).filter(Boolean);
    const out = fs.readFileSync(file, "utf8").split(/\r?\n/).map((line) => {
      if (line.startsWith("ADMIN_ALLOW_IPS=")) {
        const parts = line.slice("ADMIN_ALLOW_IPS=".length).trim().split(/\s+/).filter(Boolean);
        for (const gw of gws) {
          const cidr = gw.includes(":") ? `${gw}/128` : `${gw}/32`;
          if (!parts.includes(gw) && !parts.includes(cidr)) {
            parts.push(cidr);
          }
        }
        return `ADMIN_ALLOW_IPS=${parts.join(" ")}`;
      }
      return line;
    });
    fs.writeFileSync(file, out.join("\n"));
  ' "$ENV_FILE" "$BRIDGE_GWS"
  chmod 600 "$ENV_FILE"
  load_env_file_strict "$ENV_FILE"
  dc up -d --no-deps --force-recreate --wait caddy
  echo "INFO  caddy CADDY_ADMIN_ALLOW_IPS=$(dc exec -T caddy printenv CADDY_ADMIN_ALLOW_IPS 2>/dev/null || true)"
fi

echo "INFO  waiting for Caddy HTTPS on https://localhost:58443..."
READY_OK=0
for _ in $(seq 1 40); do
  CODE="$(curl -k -s -o /dev/null -w '%{http_code}' --max-time 5 "https://localhost:58443/health" || true)"
  if [ "$CODE" = "200" ]; then
    READY_OK=1
    break
  fi
  sleep 2
done
if [ "$READY_OK" != "1" ]; then
  echo "FAIL  Caddy HTTPS endpoint did not become ready on https://localhost:58443" >&2
  dc logs --tail=60 caddy storefront backend-server
  exit 1
fi

echo "INFO  running production smoke tests..."

# 1. Health & readiness via uptime-check.sh
bash "$ROOT/scripts/uptime-check.sh" --base-url "https://localhost:58443" --insecure

# 2. Verify backend-worker is healthy and startup switch log lines were printed (F23)
WORKER_HEALTH="$(dc ps --format '{{.Service}} {{.Health}}' | awk '$1=="backend-worker"{print $2}')"
if [ "$WORKER_HEALTH" != "healthy" ]; then
  echo "FAIL  backend-worker health is '${WORKER_HEALTH:-absent}'" >&2
  exit 1
fi
SERVER_LOGS="$(dc logs backend-server 2>&1 || true)"
grep -Fq '[startup-switch] FULFIL_SUBMISSIONS=' <<<"$SERVER_LOGS" \
  || { echo "FAIL  backend-server logs missing [startup-switch] lines" >&2; exit 1; }
echo "OK    backend-worker healthy and startup safety switches logged"

# 3. Verify MEILI_SEARCH_KEY is rejected for write/index operations (HTTP 403)
WRITE_STATUS="$(dc run --rm --no-deps --entrypoint sh backend-server -c \
  'curl -s -o /dev/null -w "%{http_code}" -X POST -H "Authorization: Bearer $MEILI_SEARCH_KEY" -H "Content-Type: application/json" -d "{\"uid\":\"forbidden_test\"}" "$MEILI_HOST/indexes"')"
if [ "$WRITE_STATUS" != "403" ]; then
  echo "FAIL  expected HTTP 403 when writing with MEILI_SEARCH_KEY, got $WRITE_STATUS" >&2
  exit 1
fi
echo "OK    MEILI_SEARCH_KEY refused index write with HTTP 403"

# 4. Verify production startup guard refuses default/example secrets (F9)
if dc run --rm --no-deps -e JWT_SECRET=replace_with_32_byte_random_jwt_secret --entrypoint node backend-server -e '
  require("./medusa-config.js");
' >/dev/null 2>&1; then
  echo "FAIL  backend accepted .env.prod.example JWT_SECRET in production!" >&2
  exit 1
fi
echo "OK    production startup guard refused example JWT_SECRET"

# 4b. Production startup guard refuses DEMO_DATA=1
if dc exec -T -e DEMO_DATA=1 backend-server node -e '
  require("./medusa-config.js");
' >/dev/null 2>&1; then
  echo "FAIL  backend accepted DEMO_DATA=1 in production!" >&2
  exit 1
fi
echo "OK    production startup guard refused DEMO_DATA=1"

# 4c. Production startup guard refuses when any demo table holds an is_demo=true row (T12-fixes item 15)
dc exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -c "
  INSERT INTO pod_review (id, product_id, product_handle, order_id, order_line_id, author_name, author_email, rating, title, body, verified, provenance, status, is_demo)
  VALUES ('rev_smoke_demo_guard', 'prod_smoke', 'smoke-handle', 'ord_smoke', 'ordli_smoke_demo_guard', 'Demo Check', 'demo@example.invalid', 5, 'Demo guard check', 'Verifying production boot refuses demo rows.', false, 'demo', 'approved', true)
  ON CONFLICT (id) DO NOTHING;
" >/dev/null
DEMO_GUARD_REFUSED=0
if ! dc exec -T backend-server node -e '
  const { assertProductionNoDemoRows } = require("./.medusa/server/src/lib/startup-config.js");
  assertProductionNoDemoRows(process.env).then(() => process.exit(0)).catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
' >/dev/null 2>&1; then
  DEMO_GUARD_REFUSED=1
fi
dc exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -c "
  DELETE FROM pod_review WHERE id = 'rev_smoke_demo_guard';
" >/dev/null
if [ "$DEMO_GUARD_REFUSED" != "1" ]; then
  echo "FAIL  production startup guard accepted a database containing an is_demo=true row!" >&2
  exit 1
fi
echo "OK    production startup guard refused database with is_demo=true row"

# 5. Home page 200 + security headers (HSTS, CSP without unsafe-inline for scripts, frame, referrer)
HOME_HEADERS="$(mktemp)"
HOME_BODY="$(mktemp)"
HOME_CODE="$(curl -k -sS -D "$HOME_HEADERS" -o "$HOME_BODY" -w '%{http_code}' --max-time 10 "https://localhost:58443/")"
if [ "$HOME_CODE" != "200" ] || ! grep -q "USD" "$HOME_BODY"; then
  echo "FAIL  home page check failed (HTTP $HOME_CODE)" >&2
  rm -f "$HOME_HEADERS" "$HOME_BODY"
  exit 1
fi
echo "OK    home page returned HTTP 200 with USD"

node -e '
  const fs = require("fs");
  const raw = fs.readFileSync(process.argv[1], "utf8");
  const headers = {};
  for (const line of raw.split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx > 0) {
      headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
    }
  }
  const required = [
    "strict-transport-security",
    "x-content-type-options",
    "x-frame-options",
    "referrer-policy",
    "content-security-policy",
  ];
  for (const h of required) {
    if (!headers[h]) {
      console.error("FAIL  missing security header:", h);
      process.exit(1);
    }
  }
  const csp = headers["content-security-policy"];
  const scriptMatch = csp.match(/script-src\s+([^;]+)/i);
  if (!scriptMatch) {
    console.error("FAIL  CSP missing script-src:", csp);
    process.exit(1);
  }
  if (/unsafe-inline/i.test(scriptMatch[1])) {
    console.error("FAIL  CSP script-src must not contain unsafe-inline:", scriptMatch[1]);
    process.exit(1);
  }
  if (!/nonce-/i.test(scriptMatch[1])) {
    console.error("FAIL  CSP script-src missing per-request nonce:", scriptMatch[1]);
    process.exit(1);
  }
  console.log("OK    security headers verified (HSTS, nosniff, DENY, referrer, nonce CSP without unsafe-inline)");
' "$HOME_HEADERS"
rm -f "$HOME_HEADERS" "$HOME_BODY"

# 6. F21: Admin host IP restriction check WITHOUT X-Forwarded-For:
#    - Host request (from allowed loopback/gateway IP) to admin.localhost/app -> 200
#    - Request from a DIFFERENT container IP on the Docker network to admin.localhost/app -> 403!
ADMIN_ALLOWED_CODE="$(curl -k -s -o /dev/null -w '%{http_code}' --max-time 10 --resolve "admin.localhost:58443:127.0.0.1" "https://admin.localhost:58443/app")"
if [ "$ADMIN_ALLOWED_CODE" != "200" ]; then
  echo "FAIL  expected /app on admin.localhost from allowed host IP to return 200, got $ADMIN_ALLOWED_CODE" >&2
  dc exec -T caddy printenv CADDY_ADMIN_ALLOW_IPS || true
  dc logs --tail=20 caddy || true
  exit 1
fi
ADMIN_REFUSED_CODE="$(dc exec -T backend-server sh -c 'curl -k -s -o /dev/null -w "%{http_code}" --max-time 10 --resolve "admin.localhost:443:$(getent hosts caddy | awk "{print \$1}")" "https://admin.localhost/app"' 2>/dev/null \
  || dc exec -T storefront sh -c 'curl -k -s -o /dev/null -w "%{http_code}" --max-time 10 --resolve "admin.localhost:443:$(getent hosts caddy | awk "{print \$1}")" "https://admin.localhost/app"')"
if [ "$ADMIN_REFUSED_CODE" != "403" ]; then
  echo "FAIL  expected /app on admin.localhost from unapproved container IP to return 403, got $ADMIN_REFUSED_CODE" >&2
  exit 1
fi
PUB_ADMIN_REFUSED_CODE="$(dc exec -T storefront sh -c 'curl -k -s -o /dev/null -w "%{http_code}" --max-time 10 --resolve "localhost:443:$(getent hosts caddy | awk "{print \$1}")" "https://localhost/app"')"
if [ "$PUB_ADMIN_REFUSED_CODE" != "403" ]; then
  echo "FAIL  expected /app on localhost from unapproved container IP to return 403, got $PUB_ADMIN_REFUSED_CODE" >&2
  exit 1
fi
echo "OK    admin IP restriction verified without X-Forwarded-For (allowed host=200, non-allowed container=403)"

SMOKE_TMP_DIR="$(mktemp -d)"
trap 'rm -rf "${SMOKE_TMP_DIR:-}"' EXIT

# 7. Search returns products using search-only Meilisearch key (via storefront BFF /api/search)
curl -k -fsS --max-time 10 -o "$SMOKE_TMP_DIR/search.json" "https://localhost:58443/api/search?q="
VARIANT_INFO="$(node -e '
  const fs = require("fs");
  const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  if (!(data.total >= 30) || !Array.isArray(data.hits) || data.hits.length === 0) {
    console.error("FAIL  search returned insufficient products:", data.total);
    process.exit(1);
  }
  const nonPersonalised = data.hits.find((h) => h.product_type === "hoodie" || h.product_type === "sweatshirt" || h.product_type === "poster") || data.hits[0];
  console.log(nonPersonalised.handle + " " + "/" + nonPersonalised.handle + "-p" + nonPersonalised.id);
' "$SMOKE_TMP_DIR/search.json")"
VARIANT_HANDLE="$(awk '{print $1}' <<<"$VARIANT_INFO")"
VARIANT_HREF="$(awk '{print $2}' <<<"$VARIANT_INFO")"
echo "OK    search returned 30+ products via storefront /api/search (selected handle=$VARIANT_HANDLE)"

# 7a. N16: Direct /store/pod/* calls through Caddy and direct unauthenticated calls to backend are refused (403)
DIRECT_CADDY_SEARCH_CODE="$(curl -k -s -o /dev/null -w '%{http_code}' --max-time 10 -H "x-publishable-api-key: ${PK}" "https://localhost:58443/store/pod/search?q=")"
if [ "$DIRECT_CADDY_SEARCH_CODE" != "403" ]; then
  echo "FAIL  expected direct Caddy /store/pod/search to be refused with 403, got HTTP $DIRECT_CADDY_SEARCH_CODE" >&2
  exit 1
fi
DIRECT_CADDY_PROD_CODE="$(curl -k -s -o /dev/null -w '%{http_code}' --max-time 10 -H "x-publishable-api-key: ${PK}" "https://localhost:58443/store/pod/products/${VARIANT_HANDLE}")"
if [ "$DIRECT_CADDY_PROD_CODE" != "403" ]; then
  echo "FAIL  expected direct Caddy /store/pod/products/* to be refused with 403, got HTTP $DIRECT_CADDY_PROD_CODE" >&2
  exit 1
fi
DIRECT_BACKEND_CODE="$(dc exec -T storefront sh -c "curl -s -o /dev/null -w '%{http_code}' --max-time 10 -H 'x-publishable-api-key: ${PK}' 'http://backend-server:59000/store/pod/search?q='")"
if [ "$DIRECT_BACKEND_CODE" != "403" ]; then
  echo "FAIL  expected direct backend /store/pod/search without X-BFF-Auth to return 403, got HTTP $DIRECT_BACKEND_CODE" >&2
  exit 1
fi
echo "OK    N16 direct /store/pod/* calls refused (Caddy=403, direct backend without X-BFF-Auth=403, storefront /api/search=200)"

# 7b. Clean production shop (DEMO_DATA=0): verify no rating markup or demo pill appears
PROD_PAGE_HREF="$(node -e '
  const fs = require("fs");
  const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  const hit = data.hits[0];
  if (!hit || !hit.handle || !hit.id) process.exit(1);
  console.log("/" + hit.handle + "-p" + hit.id);
' "$SMOKE_TMP_DIR/search.json")"
curl -k -fsS --max-time 10 -o "$SMOKE_TMP_DIR/prod-page.html" "https://localhost:58443${PROD_PAGE_HREF}"
curl -k -fsS --max-time 10 -o "$SMOKE_TMP_DIR/home-check.html" "https://localhost:58443/"
node -e '
  const fs = require("fs");
  const prodHtml = fs.readFileSync(process.argv[1], "utf8");
  const homeHtml = fs.readFileSync(process.argv[2], "utf8");
  for (const [label, html] of [["product page", prodHtml], ["home page", homeHtml]]) {
    if (/AggregateRating/i.test(html)) {
      console.error(`FAIL  ${label} contains AggregateRating with DEMO_DATA=0!`);
      process.exit(1);
    }
    if (/"@type"\s*:\s*"Review"/i.test(html)) {
      console.error(`FAIL  ${label} contains Review JSON-LD with DEMO_DATA=0!`);
      process.exit(1);
    }
    if (/data-testid="product-rating"/i.test(html)) {
      console.error(`FAIL  ${label} contains rating markup with DEMO_DATA=0!`);
      process.exit(1);
    }
    if (/data-testid="demo-data-pill"/i.test(html)) {
      console.error(`FAIL  ${label} contains demo-data-pill in production!`);
      process.exit(1);
    }
  }
  console.log("OK    clean production shop has zero rating markup, zero AggregateRating/Review JSON-LD, and no demo pill");
' "$SMOKE_TMP_DIR/prod-page.html" "$SMOKE_TMP_DIR/home-check.html"

# 8. Checkout session & /checkout HTML placeholder check (Item 13) + manual-test refusal in production
curl -k -fsS --max-time 10 -o "$SMOKE_TMP_DIR/variant-page.html" "https://localhost:58443${VARIANT_HREF}"
VARIANT_ID="$(node -e '
  const fs = require("fs");
  const html = fs.readFileSync(process.argv[1], "utf8");
  const m = html.match(/variant_[A-Za-z0-9]{10,}/);
  if (!m) {
    console.error("FAIL  no variant id found in storefront product page HTML");
    process.exit(1);
  }
  console.log(m[0]);
' "$SMOKE_TMP_DIR/variant-page.html")"

COOKIE_JAR="$(mktemp)"
curl -k -fsS -c "$COOKIE_JAR" -b "$COOKIE_JAR" -X POST \
  -H "Origin: https://localhost:58443" \
  -H "Content-Type: application/json" \
  -d "{\"variant_id\":\"${VARIANT_ID}\",\"quantity\":1}" \
  -o "$SMOKE_TMP_DIR/cart.json" \
  "https://localhost:58443/api/cart/items"
CART_ID="$(node -e 'const fs=require("fs"); const d=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); const id=d.cart?.id||d.id||""; if(!id)process.exit(1); console.log(id);' "$SMOKE_TMP_DIR/cart.json")"

curl -k -fsS -c "$COOKIE_JAR" -b "$COOKIE_JAR" -X POST \
  -H "Origin: https://localhost:58443" \
  -H "Content-Type: application/json" \
  -d '{"email":"smoke@example.com","shipping_address":{"first_name":"Smoke","last_name":"Tester","address_1":"123 Main St","city":"Austin","province":"US-TX","postal_code":"78701","country_code":"us"}}' \
  "https://localhost:58443/api/checkout/contact-address" >/dev/null

curl -k -fsS -c "$COOKIE_JAR" -b "$COOKIE_JAR" -o "$SMOKE_TMP_DIR/session.json" "https://localhost:58443/api/checkout/session"
curl -k -fsS -c "$COOKIE_JAR" -b "$COOKIE_JAR" -o "$SMOKE_TMP_DIR/checkout.html" "https://localhost:58443/checkout"

# Item 13: No serialized or text "placeholder" in /checkout HTML or /api/checkout/session JSON
# (ignoring standard HTML <input placeholder="..."> attributes)
node -e '
  const fs = require("fs");
  const sessionRaw = fs.readFileSync(process.argv[1], "utf8");
  const htmlRaw = fs.readFileSync(process.argv[2], "utf8");
  if (/placeholder/i.test(sessionRaw)) {
    console.error("FAIL  /api/checkout/session JSON contains placeholder in production!");
    process.exit(1);
  }
  const htmlWithoutInputAttr = htmlRaw
    .replace(/\bplaceholder="[^"]*"/g, "")
    // The same input hint inside the React payload is a string. Our unconfirmed-data flag is `true`.
    .replace(/\\?"placeholder\\?":\s*\\?"[^"\\]*\\?"/g, "");
  if (/placeholder/i.test(htmlWithoutInputAttr)) {
    const m = htmlWithoutInputAttr.match(/.{0,40}placeholder.{0,40}/i);
    console.error("FAIL  /checkout HTML contains placeholder in production:", m && m[0]);
    process.exit(1);
  }
  console.log("OK    /checkout HTML and checkout session JSON contain zero placeholder metadata in production");
' "$SMOKE_TMP_DIR/session.json" "$SMOKE_TMP_DIR/checkout.html"

SHIPPING_OPT_ID="$(node -e '
  const fs = require("fs");
  const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  const s = d.checkout || d;
  const allowLocalManual = process.env.ALLOW_LOCAL_MANUAL_TEST_PAYMENT === "1";
  const providers = s.payment_providers || [];
  if (!allowLocalManual && providers.some((p) => p.code === "manual-test" || p.id === "pp_manual-test_dev")) {
    console.error("FAIL  manual-test provider listed in production checkout session!");
    process.exit(1);
  }
  const opt = (s.shipping_options || [])[0];
  if (!opt || !opt.id) {
    console.error("FAIL  no shipping option in checkout session");
    process.exit(1);
  }
  console.log(opt.id);
' "$SMOKE_TMP_DIR/session.json")"

curl -k -fsS -c "$COOKIE_JAR" -b "$COOKIE_JAR" -X POST \
  -H "Origin: https://localhost:58443" \
  -H "Content-Type: application/json" \
  -d "{\"option_id\":\"${SHIPPING_OPT_ID}\"}" \
  "https://localhost:58443/api/checkout/shipping" >/dev/null

if [ "${ALLOW_LOCAL_MANUAL_TEST_PAYMENT:-0}" != "1" ]; then
  PAY_BODY="$(mktemp)"
  PAY_CODE="$(curl -k -sS -c "$COOKIE_JAR" -b "$COOKIE_JAR" -o "$PAY_BODY" -w '%{http_code}' -X POST \
    -H "Origin: https://localhost:58443" \
    -H "Content-Type: application/json" \
    -H "Idempotency-Key: smoke-pay-$(date +%s)" \
    -d '{"provider_id":"pp_manual-test_dev"}' \
    "https://localhost:58443/api/checkout/payment-session")"
  rm -f "$COOKIE_JAR"
  if [ "$PAY_CODE" != "400" ] && [ "$PAY_CODE" != "403" ]; then
    echo "FAIL  expected manual-test payment session to be refused (400/403), got HTTP $PAY_CODE: $(cat "$PAY_BODY")" >&2
    rm -f "$PAY_BODY"
    exit 1
  fi
  echo "OK    manual-test payment order refused in production (HTTP $PAY_CODE, cart=$CART_ID)"
  rm -f "$PAY_BODY"
else
  rm -f "$COOKIE_JAR"
  echo "OK    checkout session prepared with ALLOW_LOCAL_MANUAL_TEST_PAYMENT=1 on localhost (cart=$CART_ID)"
fi

# 9. Item 7 (N05): Forged X-Forwarded-For through Caddy must be overwritten and rate-limited by real address
XFF_HIT_429=0
for i in $(seq 1 18); do
  FORGED_IP="203.0.113.${i}"
  RL_CODE="$(curl -k -sS -o /dev/null -w '%{http_code}' -X POST \
    -H "Origin: https://localhost:58443" \
    -H "Content-Type: application/json" \
    -H "X-Forwarded-For: ${FORGED_IP}" \
    -H "X-BFF-Auth: v1.9999999999.0000000000000000000000000000000000000000000000000000000000000000" \
    -d "{\"email\":\"xff-smoke-${i}@example.com\"}" \
    "https://localhost:58443/api/newsletter")"
  if [ "$RL_CODE" = "429" ]; then
    XFF_HIT_429=1
    break
  fi
done
if [ "$XFF_HIT_429" != "1" ]; then
  echo "FAIL  forged X-Forwarded-For bypassed rate limit through Caddy (expected 429 within 18 requests)" >&2
  exit 1
fi
echo "OK    forged X-Forwarded-For through Caddy was overwritten and rate-limited by real address (HTTP 429)"

echo "SMOKE: PASS"
