#!/usr/bin/env bash
# Item 12 (F22): Runs the full manual-test Playwright buy flow against the production build
# (podstore-prodlocal) with production nonce CSP active and ALLOW_LOCAL_MANUAL_TEST_PAYMENT=1
# on DOMAIN=localhost, asserting zero CSP violations.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cleanup() {
  bash "$ROOT/scripts/prod-local.sh" down >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "INFO  booting podstore-prodlocal with ALLOW_LOCAL_MANUAL_TEST_PAYMENT=1 on DOMAIN=localhost..."
ALLOW_LOCAL_MANUAL_TEST_PAYMENT=1 bash "$ROOT/scripts/prod-local.sh"

echo "INFO  running Playwright production-CSP checkout test..."
PROD_CSP_BASE_URL="https://localhost:58443" pnpm --filter storefront run e2e:prod-csp

echo "PROD_CSP_CHECKOUT: PASS"
