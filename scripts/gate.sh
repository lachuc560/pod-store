#!/usr/bin/env bash
# Quality gate for pod-store. Agents must not edit this file.
# Every stage either passes, fails, or is listed as NOT PRESENT (which fails once the
# task that introduces it is marked done in docs/tasks/).
set -u
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
KIT="${UX_UI_KIT:-$ROOT/vendor/ux-ui-kit}"
fail=0
pass() { echo "PASS  $1"; }
bad()  { echo "FAIL  $1"; fail=1; }
run()  { local name="$1"; shift; if "$@" >"logs/gate-${name// /_}.log" 2>&1; then pass "$name"; else bad "$name (see logs/gate-${name// /_}.log)"; fi; }
mkdir -p logs

# 1. Files that must exist
for f in package.json pnpm-workspace.yaml infra/docker-compose.yml apps/backend/package.json \
         apps/storefront/package.json packages/tokens/build.mjs packages/tokens/brand.css \
         scripts/dev-up.sh scripts/dev-down.sh apps/backend/.env.example; do
  [ -e "$f" ] && pass "exists $f" || bad "missing $f"
done

# 2. No secrets or env files tracked, no emoji, no native select, blocked terms
if git ls-files --others --cached --exclude-standard | grep -E '(^|/)\.env(\.local)?$' >/dev/null; then bad "an .env file is not git-ignored"; else pass "env files ignored"; fi
# A broad ignore rule once hid the upload routes, so a clone would have missed real code.
if git ls-files -oi --exclude-standard -- 'apps/*/src' 'packages/*/src' tools data | grep -vE '(^|/)(node_modules|dist)/|\.DS_Store' >logs/gate-ignored.log; then bad "source files are git-ignored (logs/gate-ignored.log)"; else pass "no source file is git-ignored"; fi
SRC_DIRS=()
for d in apps/backend/src apps/storefront/src apps/storefront/app packages tools data; do [ -d "$d" ] && SRC_DIRS+=("$d"); done
if [ ${#SRC_DIRS[@]} -gt 0 ]; then
  if python3 - "${SRC_DIRS[@]}" >logs/gate-emoji.log 2>&1 <<'PY'
import os, re, sys
pat = re.compile('[\U0001F300-\U0001FAFF☀-➿️]')
skip = {'node_modules', 'dist', '.next', '.next-payments', '.medusa', '.git'}
hits = 0
for root in sys.argv[1:]:
    for d, dirs, files in os.walk(root):
        dirs[:] = [x for x in dirs if x not in skip]
        for f in files:
            p = os.path.join(d, f)
            try:
                text = open(p, encoding='utf-8').read()
            except (UnicodeDecodeError, OSError):
                continue
            if pat.search(text):
                print(p); hits += 1
sys.exit(1 if hits else 0)
PY
  then pass "no emoji"; else bad "emoji found (logs/gate-emoji.log)"; fi
  if grep -rIl --exclude-dir=node_modules --exclude-dir=dist --exclude-dir='.next*' --exclude-dir=.medusa \
       --include='*.tsx' --include='*.jsx' --include='*.html' '<select' "${SRC_DIRS[@]}" >logs/gate-select.log 2>/dev/null; then bad "native <select> found (logs/gate-select.log)"; else pass "no native select"; fi
  if grep -rInE --exclude-dir=node_modules --exclude-dir=dist --exclude-dir='.next*' --exclude-dir=.medusa \
       --include='*.css' '#[0-9a-fA-F]{3,8}\b' apps/storefront 2>/dev/null | grep -v 'tokens' >logs/gate-hex.log; then bad "hardcoded hex in storefront CSS (logs/gate-hex.log)"; else pass "no hardcoded hex in storefront CSS"; fi
fi
if [ -f data/blocked-terms.txt ] && [ -d data ]; then
  if grep -rIniwFf data/blocked-terms.txt --exclude=blocked-terms.txt data >logs/gate-blocked.log 2>/dev/null; then bad "blocked brand term in data/ (logs/gate-blocked.log)"; else pass "no blocked terms in data"; fi
fi

# 3. Install, tokens, types, tests, build
run "pnpm install" pnpm install --frozen-lockfile
run "tokens build" node packages/tokens/build.mjs
[ -s packages/tokens/dist/tokens.css ] && pass "tokens.css written" || bad "packages/tokens/dist/tokens.css empty or missing"
if ls packages/tokens/*contrast* >/dev/null 2>&1; then run "tokens contrast" node "$(ls packages/tokens/*contrast* | head -1)"; else bad "tokens contrast script missing"; fi
run "typecheck" pnpm -r --if-present run typecheck
run "tests" pnpm -r --if-present run test
run "build" pnpm -r --if-present run build
for p in apps/backend apps/storefront; do
  node -e "const s=require('./$p/package.json').scripts||{};process.exit(s.typecheck&&s.test&&s.build?0:1)" \
    && pass "$p has typecheck, test, build scripts" || bad "$p lacks a typecheck, test or build script"
done

# 4. Services and live endpoints
run "compose config" docker compose -f infra/docker-compose.yml config -q
run "dev-up" bash scripts/dev-up.sh
PK="$(grep -hE '^NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=|PUBLISHABLE' apps/storefront/.env.local 2>/dev/null | head -1 | cut -d= -f2- | tr -d '"')"
probe() { # name url expected-substring
  local body code
  for i in $(seq 1 40); do
    code=$(curl -s -o logs/gate-probe.body -w '%{http_code}' --max-time 5 -H "x-publishable-api-key: $PK" "$2" || true)
    [ "$code" = "200" ] && break; sleep 3
  done
  body=$(cat logs/gate-probe.body 2>/dev/null || true)
  if [ "$code" = "200" ] && { [ -z "${3:-}" ] || echo "$body" | grep -q "$3"; }; then pass "$1 ($2)"; else bad "$1 ($2) got HTTP $code"; fi
}
probe "backend health" "http://localhost:59000/health"
probe "pod health route" "http://localhost:59000/store/pod/health" '"ok":true'
probe "admin app" "http://localhost:59000/app"
probe "storefront home" "http://localhost:58000/" "USD"
for s in postgres redis meilisearch; do
  st=$(docker compose -f infra/docker-compose.yml ps --format '{{.Service}} {{.Health}}' 2>/dev/null | awk -v s="$s" '$1==s{print $2}')
  [ "$st" = "healthy" ] && pass "docker $s healthy" || bad "docker $s is '${st:-absent}'"
done

# 5. Stages added as tasks land. docs/tasks/.stage is set by Claude, never by an agent.
STAGE="$(cat docs/tasks/.stage 2>/dev/null || echo 1)"
if [ "$STAGE" -ge 2 ]; then
  run "catalog validate" pnpm catalog:validate
  run "catalog import live" pnpm catalog:import:live
  pnpm catalog:import:live >logs/gate-import2.log 2>&1
  if grep -Eq 'IMPORT: created=0 updated=0 unchanged=[1-9]' logs/gate-import2.log; then pass "import is idempotent"; else bad "second import changed something (logs/gate-import2.log)"; fi
  run "search reindex" pnpm --filter backend run search:reindex
  curl -s --max-time 10 -H "x-publishable-api-key: $PK" "http://localhost:59000/store/pod/search?q=" >logs/gate-search.json
  node -e "const r=JSON.parse(require('fs').readFileSync('logs/gate-search.json','utf8'));const f=r.facets||r.facet_counts||{};if(!(r.total>=30)||!Object.keys(f).length||!(r.hits||[]).length)process.exit(1)" \
    && pass "search returns 30+ products with facets" || bad "search route (logs/gate-search.json)"
  curl -s --max-time 10 -H "x-publishable-api-key: $PK" "http://localhost:59000/store/pod/search?q=&page=1" | grep -qi '"status":"draft"' && bad "draft product in search" || pass "no drafts in search"
  [ "$(grep -cv '^\s*$' data/blocked-terms.txt 2>/dev/null || echo 0)" -ge 150 ] && pass "blocked terms list has 150+" || bad "blocked-terms.txt under 150 lines"
fi
if [ "$STAGE" -ge 3 ]; then
  if node scripts/gates/ui-check.mjs "$STAGE" >logs/gate-ui-check.log 2>&1; then pass "rendered page checks"; else bad "rendered page checks (logs/gate-ui-check.log)"; grep '^FAIL' logs/gate-ui-check.log | head -20; fi
  run "kit emoji check" python3 "$KIT/scripts/check_no_emoji.py" apps/storefront/src packages/tokens/brand.css
  run "kit native select lint" python3 "$KIT/scripts/lint_native_select.py" apps/storefront/src
  run "storefront e2e" pnpm --filter storefront run e2e
  [ "$(ls docs/screens/T03 2>/dev/null | wc -l)" -ge 6 ] && pass "T03 screenshots saved" || bad "docs/screens/T03 has fewer than 6 screenshots"
fi
if [ "$STAGE" -ge 4 ]; then
  run "personalizer tests" pnpm --filter "./packages/personalizer" run test
  [ "$(ls docs/screens/T04 2>/dev/null | wc -l)" -ge 6 ] && pass "T04 screenshots saved" || bad "docs/screens/T04 has fewer than 6 screenshots"
fi
if [ "$STAGE" -ge 5 ]; then
  [ "$(ls logs/mail/*.html 2>/dev/null | wc -l)" -ge 1 ] && pass "order email written to logs/mail" || bad "no order email in logs/mail"
  grep -rqs "manual-test" apps/backend/src && pass "manual-test payment provider present" || bad "manual-test payment provider missing"
  if grep -rInE "(sk_live_|sk_test_[A-Za-z0-9]{10}|whsec_[A-Za-z0-9]{10})" --exclude-dir=node_modules --exclude-dir='.next*' --exclude-dir=.medusa apps packages tools data >logs/gate-keys.log 2>/dev/null; then bad "payment key in source (logs/gate-keys.log)"; else pass "no payment keys in source"; fi
fi
if [ "$STAGE" -ge 6 ]; then
  [ "$(ls logs/fulfil/*.json 2>/dev/null | wc -l)" -ge 2 ] && pass "fulfilment payloads written" || bad "fewer than 2 payload files in logs/fulfil"
  if [ -n "$(find apps/backend/src/modules/fulfil -name merchize-map.ts 2>/dev/null | head -1)" ]; then pass "merchize mapping file present"; else bad "merchize-map.ts missing under apps/backend/src/modules/fulfil"; fi
  if [ "$(ls logs/fulfil/print/*.png 2>/dev/null | wc -l)" -ge 1 ]; then pass "print file rendered"; else bad "no print file in logs/fulfil/print"; fi
  if grep -rInE "https?://[a-z0-9.-]*merchize" --include=*.ts apps/backend/src 2>/dev/null | grep -v -E "^[^:]+:[0-9]+:\s*(//|\*)" | grep -q .; then bad "Merchize URL hardcoded in code (must come from env)"; else pass "no hardcoded supplier URL in code"; fi
fi
if [ "$STAGE" -ge 7 ]; then
  SF="http://localhost:58000"
  curl -fsS "$SF/sitemap.xml" 2>/dev/null | grep -q "<sitemapindex" && pass "sitemap index" || bad "sitemap.xml is not a sitemap index"
  curl -fsS "$SF/robots.txt" 2>/dev/null | grep -qi "Disallow: /checkout" && pass "robots.txt disallows checkout" || bad "robots.txt missing Disallow: /checkout"
  PP="$(curl -fsS "$SF/shop/ornament" 2>/dev/null | grep -oE 'href="/[a-z0-9-]+-p[A-Za-z0-9_]+"' | head -1 | cut -d'"' -f2)"
  if [ -n "$PP" ] && curl -fsS "$SF$PP" 2>/dev/null | grep -q '"@type":"Product"'; then pass "Product JSON-LD on product page"; else bad "no Product JSON-LD on product page ($PP)"; fi
  if curl -fsS "$SF$PP" 2>/dev/null | grep -q 'AggregateRating'; then bad "AggregateRating present with no real reviews"; else pass "no rating markup without reviews"; fi
  for pg in about shipping returns privacy terms contact; do
    [ "$(curl -s -o /dev/null -w '%{http_code}' "$SF/$pg")" = 200 ] || bad "static page /$pg is not 200"
  done
  # Status codes must survive streaming: a loading.tsx above a route that calls notFound()
  # or redirect() turns 404/308 into 200 (soft 404s). Lesson from the Opus pass, 05/12.
  for pair in "/no-such-product-xyz:404" "/shop/nonsense-type:404" "/shop/ornaments:308"; do
    u="${pair%:*}"; want="${pair##*:}"
    got="$(curl -s -o /dev/null -w '%{http_code}' "$SF$u")"
    [ "$got" = "$want" ] && pass "$u answers $want" || bad "$u answers $got, expected $want (loading.tsx above notFound/redirect?)"
  done
  if curl -fsS "$SF/" 2>/dev/null | grep -oE '<script[^>]+src="https?://[^"]+"' | grep -v localhost | grep -q .; then bad "third-party script tag on home"; else pass "no third-party scripts"; fi
  if [ -x scripts/lighthouse.sh ] && bash scripts/lighthouse.sh >logs/gate-lighthouse.log 2>&1 && python3 - <<'PY'
import json,sys
try: rows=json.load(open('logs/lighthouse/summary.json'))
except Exception as e: print('FAIL  lighthouse summary unreadable:',e); sys.exit(1)
bad=0
if len(rows)<3: print('FAIL  lighthouse summary has fewer than 3 pages'); bad=1
for r in rows:
    line=f"{r.get('page')}: perf={r.get('performance')} lcp_ms={r.get('lcp_ms')} cls={r.get('cls')}"
    if not (r.get('performance',0)>=85 and r.get('lcp_ms',1e9)<=2500 and r.get('cls',1)<=0.1): print('FAIL  lighthouse',line); bad=1
    else: print('INFO  lighthouse',line)
sys.exit(bad)
PY
  then pass "lighthouse budget"; else bad "lighthouse budget (logs/gate-lighthouse.log)"; fi
fi
if [ "$STAGE" -ge 8 ]; then
  for f in infra/docker-compose.prod.yml infra/.env.prod.example scripts/prod-local.sh scripts/backup.sh scripts/restore.sh docs/DEPLOY.md; do
    [ -s "$f" ] || bad "missing $f"
  done
  if [ -f infra/.env.prod.example ] && docker compose -f infra/docker-compose.prod.yml --env-file infra/.env.prod.example config >logs/gate-prod-config.log 2>&1; then pass "production compose file is valid"; else bad "production compose config (logs/gate-prod-config.log)"; fi
  if grep -InE "(sk_live_|sk_test_[A-Za-z0-9]{10}|whsec_[A-Za-z0-9]{10})" infra/.env.prod.example >/dev/null 2>&1; then bad "real-looking key in .env.prod.example"; else pass "no keys in production example env"; fi
  # A pass from an older build proves nothing: rerun after changing what production boots from.
  STALE="$(find infra scripts/deploy.sh scripts/prod-local.sh pnpm-lock.yaml apps/backend/medusa-config.ts \
    apps/backend/src/lib/startup-config.ts apps/backend/src/lib/payment-config.ts apps/storefront/next.config.ts \
    apps/backend/src/modules/*/migrations -type f -newer logs/prod-local.log ! -name '.env*' 2>/dev/null | head -3)"
  if [ -n "$STALE" ]; then bad "logs/prod-local.log is older than $(echo $STALE) (run scripts/prod-local.sh > logs/prod-local.log)"; fi
  grep -q "SMOKE: PASS" logs/prod-local.log 2>/dev/null && pass "production smoke test log" || bad "logs/prod-local.log has no SMOKE: PASS (run scripts/prod-local.sh > logs/prod-local.log)"
fi

if [ "$STAGE" -ge 9 ]; then
  if grep -nE '[^_a-zA-Z]review_count|[^_a-zA-Z]rating\b' apps/storefront/src/lib/jsonld.ts | grep -vE 'real_rating|ratingValue|AggregateRating|reviewRating|bestRating|worstRating|^\s*[0-9]+:\s*//' | grep -q 'product\.\(review_count\|rating\)'; then bad "jsonld.ts still falls back to review_count / rating (demo data can reach structured data)"; else pass "structured data uses real review fields only"; fi
  if grep -nE 'row\.email|\.email\.trim\(\)\.toLowerCase\(\) *=== *customerEmail' apps/backend/src/api/store/pod/account/orders/route.ts >/dev/null; then bad "account orders route still authorises by email"; else pass "account orders authorised by customer id only"; fi
  if grep -n 'Boolean(body.approve)' apps/backend/src/api/admin/reviews/route.ts >/dev/null; then bad "admin review import coerces approve with Boolean()"; else pass "review import approve is strict"; fi
  if grep -rnE 'position: *sticky' apps/storefront/src/components/SiteHeader.module.css >/dev/null; then bad "site header is sticky again (it covers the sticky product preview)"; else pass "site header is not sticky"; fi
  # Customers are in the US. Checks rendered text only: addresses, ids and data-* keep their names.
  if python3 - <<'PY' >logs/gate-spelling.log 2>&1
import html, re, sys, urllib.request
SF = "http://localhost:58000"
BRITISH = re.compile(r"\b(personalis\w+|(?:water)?colours?|favourites?|grey|customis\w+|jewellery|cancelled|authoris\w+)\b", re.I)
def get(p):
    return urllib.request.urlopen(SF + p, timeout=30).read().decode()
pages = ["/", "/shop/ornament", "/shop/hoodie", "/search?q=mug", "/create", "/guides", "/reviews", "/support", "/returns", "/shipping", "/about", "/privacy", "/cart", "/checkout"]
for shop in ("/shop/ornament", "/shop/hoodie"):
    pages += re.findall(r'href="(/[a-z0-9-]+-p[A-Za-z0-9_]+)"', get(shop))[:2]
bad = 0
for p in pages:
    body = re.sub(r"(?s)<(script|style)\b.*?</\1>", " ", get(p))
    text = html.unescape(re.sub(r"<[^>]+>", " ", body) + " " + " ".join(re.findall(r'(?:alt|aria-label|title|placeholder|content)="([^"]*)"', body)))
    hits = sorted({m.group(0) for m in BRITISH.finditer(text)})
    if hits:
        print(p, hits); bad = 1
sys.exit(bad)
PY
  then pass "US spelling on rendered pages"; else bad "British spelling on a page (logs/gate-spelling.log)"; fi
  # Card and PayPal checkout against local stand-ins: decline, lost tab, refund, forged webhook.
  run "payment flows" bash scripts/test-payments.sh
fi

echo
if [ "$fail" = 0 ]; then echo "GATE: PASS"; else echo "GATE: FAIL"; fi
exit "$fail"
