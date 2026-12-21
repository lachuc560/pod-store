# T08 Report: Deployment Package, Backups, Monitoring

1. DONE (Multi-stage production Dockerfiles in `apps/backend/Dockerfile` with separate `server` and `worker` targets running `medusa start -H 0.0.0.0 -p 59000 --json`, and `apps/storefront/Dockerfile` using Next.js standalone output; pinned `node:26.13.0-bookworm-slim` base images and `pnpm@11.25.0`, non-root `node` user, explicit `/health` Docker healthchecks, and root `.dockerignore`)
2. DONE (`infra/docker-compose.prod.yml` under isolated Compose project `podstore-prod` with its own volumes and internal bridge network, running pinned `postgres:17.2-alpine`, password-protected `redis:7.4-alpine`, `getmeili/meilisearch:v1.12.8`, `backend-server`, `backend-worker`, `storefront`, and `caddy:2.9-alpine` as the only container publishing host ports; automatic TLS driven by `DOMAIN` in `infra/Caddyfile`; all variables documented without real secrets in `infra/.env.prod.example`; `docker compose -f infra/docker-compose.prod.yml --env-file infra/.env.prod.example config` passes; Meilisearch uses separate `MEILI_SEARCH_KEY` (search-only on `pod_products`) and `MEILI_INDEX_KEY` (indexing/swap), provisioned by `apps/backend/src/scripts/meili-provision-keys.ts` and verified to return HTTP 403 on write attempts with `MEILI_SEARCH_KEY`)
3. DONE (Startup guard in `apps/backend/src/lib/startup-config.ts`, enforced in both `apps/backend/medusa-config.ts` outside build phase and `apps/backend/src/modules/pod/loaders/validate-startup-config.ts`: refuses production boot on default/short secrets or dev DB password, missing/non-distinct Meilisearch search vs master/index keys, `manual-test` payment provider, missing live payment provider unless `ALLOW_NO_LIVE_PAYMENTS=1`, active dry-run fulfilment suppliers unless `ALLOW_DRY_FULFIL=1`, placeholder tax rates in `data/tax.json` unless `ALLOW_PLACEHOLDER_TAX=1`, and placeholder template/supplier costs unless `ALLOW_PLACEHOLDER_COSTS=1`; covered by 9 unit tests in `apps/backend/src/lib/__tests__/startup-config.spec.ts` plus live container refusal check in `scripts/prod-local.sh`)
4. DONE (Env-driven file storage configuration in `apps/backend/src/lib/file-storage-config.ts` wired into `apps/backend/medusa-config.ts`: defaults to `@medusajs/medusa/file-local` in development and configures `@medusajs/medusa/file-s3` from `STORAGE_PROVIDER=s3` / `S3_*` env vars with custom endpoint, path style, ACL toggle, and public/private support for product images and private uploads/print files; storefront supports optional `NEXT_PUBLIC_MEDIA_BASE_URL` for Next/Image `remotePatterns` and CSP `img-src`; covered by unit tests in `apps/backend/src/lib/__tests__/file-storage-config.spec.ts`)
5. DONE (`scripts/backup.sh` creates compressed PostgreSQL dumps and uploads archives while excluding rebuildable Meilisearch, writes `manifest.json` and `SHA256SUMS`, retains 14 daily and 8 weekly snapshots, and supports optional S3-compatible off-site upload via `BACKUP_S3_BUCKET`; `scripts/restore.sh` verifies checksums, requires `--force` for live DB overwrite, supports safe `--scratch --target-db` restores, and prints restored table row counts; verified end-to-end by `scripts/test-backup-restore.sh`: `BACKUP_RESTORE_TEST: PASS (products=67, daily=14, weekly=8)` matching source row counts across `product=67`, `pod_template=14`, `pod_design=62`, `region=1`)
6. DONE (Security headers and request limits at both proxy (`infra/Caddyfile`) and apps (`apps/storefront/src/proxy.ts`, `apps/storefront/src/lib/security-headers.ts`, `apps/storefront/next.config.ts`, `apps/backend/src/api/middlewares.ts`): HSTS, per-request cryptographic nonce CSP without `'unsafe-inline'` in `script-src`, `X-Frame-Options: DENY` (SAMEORIGIN on admin), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, request size limits (25 MB uploads, 1 MB webhooks, 2 MB general), and admin paths `/app` + `/admin` blocked (HTTP 403) on public `DOMAIN` outside `ADMIN_ALLOW_IPS` and served on separate `ADMIN_DOMAIN`; verified in unit tests and live HTTPS smoke test)
7. DONE (`/health` and `/ready` implemented on both apps: backend `GET /ready` checks live Postgres, Redis, and Meilisearch; storefront `GET /health` and `GET /ready` check backend connectivity and catalog readability; structured JSON logging with secret redaction in `apps/backend/src/lib/logger.ts`, `apps/storefront/src/lib/logger.ts`, and `medusa start --json`; vendor-neutral `ErrorReporter` interface defaulting to disabled `NoopErrorReporter` in `apps/backend/src/lib/error-reporter.ts` and `apps/storefront/src/lib/error-reporter.ts`; `scripts/uptime-check.sh` monitors all 5 endpoints with optional `--json` and `UPTIME_WEBHOOK_URL`)
8. DONE (`scripts/prod-local.sh` builds production images, brings up the isolated `podstore-prod` stack on ports `58080` and `58443` with Caddy internal self-signed TLS, provisions scoped Meilisearch keys, runs migrations, admin/base seed, live catalogue import, and search reindex, and runs full smoke checks: home HTTP 200 with security headers, search returning 30+ products, full `manual-test` checkout refused with HTTP 400 in production mode, admin host/IP restriction verified, and all health/readiness endpoints green via `scripts/uptime-check.sh`; `logs/prod-local.log` ends with `SMOKE: PASS`; production stack subsequently brought down cleanly via `bash scripts/prod-local.sh down`, leaving the development `podstore` Docker stack running and untouched)
9. DONE (`docs/DEPLOY.md` documents owner prerequisites, fresh Ubuntu 24.04 server setup, first deployment, updates, rollback, automated backup/restore, monitoring, and an auto-generated Launch Checklist produced by `scripts/generate-launch-checklist.mjs` scanning `"placeholder": true` JSON entries, `placeholder=true` supplier CSV rows, `DRAFT:` files, active dry-run suppliers, and `UNVERIFIED` supplier API mappings; verified fresh with `node scripts/generate-launch-checklist.mjs --check`)

## Verification Summary

- `bash scripts/test-backup-restore.sh`: `BACKUP_RESTORE_TEST: PASS (products=67, daily=14, weekly=8)`
- `bash scripts/prod-local.sh > logs/prod-local.log 2>&1`: `SMOKE: PASS` (then `bash scripts/prod-local.sh down` -> `PROD_LOCAL: DOWN`)
- `node scripts/generate-launch-checklist.mjs --check`: `CHECKLIST: UP TO DATE` (detected 29 JSON placeholder items, 266 placeholder supplier CSV rows, 6 DRAFT pages, 2 dry-run suppliers, and 14 unverified Merchize API mappings)
- Backend unit tests: 23 test files, 125 tests passed
- Storefront unit tests: 7 test files, 25 tests passed
- `bash scripts/gate.sh`: `GATE: PASS`

## Gate Output (last 30 lines)

```text
PASS  no drafts in search
PASS  blocked terms list has 150+
PASS  rendered page checks
PASS  kit emoji check
PASS  kit native select lint
PASS  storefront e2e
PASS  T03 screenshots saved
PASS  personalizer tests
PASS  T04 screenshots saved
PASS  order email written to logs/mail
PASS  manual-test payment provider present
PASS  no payment keys in source
PASS  fulfilment payloads written
PASS  merchize mapping file present
PASS  print file rendered
PASS  no hardcoded supplier URL in code
PASS  sitemap index
PASS  robots.txt disallows checkout
PASS  Product JSON-LD on product page
PASS  no rating markup without reviews
PASS  no third-party scripts
INFO  lighthouse /: perf=100 lcp_ms=1221 cls=0.0
INFO  lighthouse /shop/mug: perf=98 lcp_ms=2283 cls=0.0
INFO  lighthouse /wreath-ornament-pprod_01M8VT8WKGJ222P81NN6BDPA70: perf=98 lcp_ms=2433 cls=0.0
PASS  lighthouse budget
PASS  production compose file is valid
PASS  no keys in production example env
PASS  production smoke test log

GATE: PASS
```

## Could Not Verify Locally

- Deployment to a remote Ubuntu Linux host and real Let's Encrypt ACME certificate issuance on a public domain (no server or domain has been provisioned yet; local HTTPS was verified with Caddy's internal self-signed TLS on `https://localhost:58443` and `https://admin.localhost:58443`).
- Live S3-compatible object storage upload/download and off-site S3 backup transfer against a cloud bucket (no cloud storage credentials exist yet; S3 provider configuration mapping and validation are verified by unit tests, and local disk storage is exercised in `prod-local.sh`).
- Live Stripe, PayPal, SMTP, and Merchize API calls (no live third-party accounts or credentials exist; supplier APIs were not contacted).
