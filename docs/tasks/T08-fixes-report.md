# T08-fixes report

## Item results

1. DONE -- `scripts/prod-local.sh` uses `-p podstore-prodlocal`, its own isolated named volumes (`podstore-prodlocal_*`), and `logs/prod-local.env`; refuses to run if `podstore-prod` exists or `DOMAIN` is not `localhost`; `down -v` appears only for `podstore-prodlocal`. Verified by `node scripts/check-no-prod-down-v.mjs` (`PASS`) and live non-`localhost` refusal test (`PASS: prod-local.sh refused non-localhost DOMAIN`).
2. DONE -- `apps/backend/src/lib/startup-config.ts` rejects every secret containing `replace`, `changeme`, `example`, or `placeholder` (case-insensitive, any separator), secrets under 32 characters, low-entropy secrets, duplicate secrets across any two variables, and dev database/Redis passwords, naming only variable names and never values. Verified by `apps/backend/src/lib/__tests__/startup-config.spec.ts` (loads real `infra/.env.prod.example`) and live refusal check in `scripts/prod-local.sh`.
3. DONE -- `apps/backend/src/lib/startup-config.ts` and `apps/backend/src/modules/fulfil/service.ts` fail closed for every production safety switch (`ALLOW_DRY_FULFIL`, `MERCHIZE_ALLOW_UNVERIFIED`, `ALLOW_PLACEHOLDER_TAX`, `ALLOW_PLACEHOLDER_COSTS`, `ALLOW_NO_LIVE_PAYMENTS`, `ALLOW_LOCAL_MANUAL_TEST_PAYMENT`, `DEMO_CATALOG`, `FULFIL_SUBMISSIONS`), fail closed on missing data config files, and print one `[startup-switch]` line per switch at start-up. Verified by `apps/backend/src/lib/__tests__/startup-config.spec.ts` and live `backend-server` log check in `scripts/prod-local.sh`.
4. DONE -- `infra/Caddyfile` applies the same `CADDY_ADMIN_ALLOW_IPS` (`ADMIN_ALLOW_IPS`, defaulting to non-routable `0.0.0.0/32` -> HTTP 403 when empty) `remote_ip` matcher to both `ADMIN_DOMAIN` and storefront admin paths, and `startup-config.ts` prints a warning when `ADMIN_ALLOW_IPS` is empty in production. Verified in `scripts/prod-local.sh` without `X-Forwarded-For` (allowed host IP = 200, separate container IP on bridge network = 403) and unit test in `startup-config.spec.ts`.
5. DONE -- `scripts/lib/parse-env.sh` implements a strict `KEY=value` parser (no `source`, no `eval`), stripping matching quotes and preserving spaces, `#`, `$`, and `=` verbatim; used by `scripts/backup.sh`, `scripts/restore.sh`, `scripts/deploy.sh`, and `scripts/prod-local.sh`. Verified by `bash scripts/test-parse-env.sh` (`PARSE_ENV_TEST: PASS`, including real `infra/.env.prod.example`).
6. DONE -- Private print files, private assets, manual bundles, and private uploads live under one durable data root (`/app/data/private`, named volume `private_data`, not under `logs/`). `scripts/backup.sh` archives `uploads.tar.gz` and `private-data.tar.gz` from named volumes/directories, fails if an expected directory is missing, writes per-archive file counts, bytes, and table row counts into `manifest.json`, and with `STORAGE_PROVIDER=s3` records bucket/prefix and prints that bucket versioning must be enabled. Verified by `bash scripts/test-backup-restore.sh` (`BACKUP_RESTORE_TEST: PASS`) and `node scripts/check-container-hardening.mjs`.
7. DONE -- `scripts/restore.sh` restores into `<name>_restore_<timestamp>`, verifies `SHA256SUMS`, `mikro_orm_migrations`, and row counts for `order`, `product`, and `fulfil_request` against `manifest.json`; without `--switch` nothing live changes, and with `--switch` it stops backend server and worker, renames old DB to `<name>_before_<timestamp>`, promotes the restored DB, restores volumes, and restarts them. Verified for both non-switch and `--switch` paths by `bash scripts/test-backup-restore.sh` (`BACKUP_RESTORE_TEST: PASS`).
8. DONE -- `scripts/restore.sh` sets `fulfil_setting.submissions_paused = 'paused'` in the restored database and prints the post-restore payment and supplier order reconciliation steps before un-pausing; `docs/DEPLOY.md` includes a dedicated "Disaster recovery" section with those steps. Verified by `bash scripts/test-backup-restore.sh` (`BACKUP_RESTORE_TEST: PASS`).
9. DONE -- `scripts/deploy.sh` handles first deploy and updates from a clean checkout: checks Docker/Compose versions, builds tokens (`packages/tokens/build.mjs` using `packages/tokens/base-tokens.css` when `ux-ui-kit` is absent, plus inside `apps/storefront/Dockerfile`), starts data services, runs migrations as a one-off container, provisions scoped Meilisearch keys and the publishable key in order into the env file, builds storefront passing `NEXT_PUBLIC_*` build args, starts apps, and runs smoke checks. `scripts/prod-local.sh` invokes `scripts/deploy.sh` for `podstore-prodlocal` (`DEPLOY: OK`, `SMOKE: PASS`).
10. DONE -- `docs/DEPLOY.md` documents git-commit image tagging, keeping the previous tag, pre-migration backups before migrations, and honest rollback (previous image plus restore of pre-migration backup when a migration is not backward compatible). `scripts/deploy.sh rollback` restarts the previous image tag and was verified live against `podstore-prodlocal` (`ROLLBACK: OK project=podstore-prodlocal tag=20261203001545`).
11. DONE -- All 7 services in `infra/docker-compose.prod.yml` run with `read_only: true` (tmpfs for `/tmp`, `/home/node/.config`, `/app/apps/storefront/.next/cache`, `/var/run/postgresql` as needed), `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]`, `mem_limit`, and JSON log rotation (`max-size: 10m`, `max-file: 5`). Verified by `node scripts/check-container-hardening.mjs` (`PASS`) and live healthy startup in `scripts/prod-local.sh`.
12. DONE -- `apps/storefront/e2e-prod/prod-csp-checkout.spec.ts` and `scripts/test-prod-csp-checkout.sh` run the full `manual-test` buy flow against the production build behind Caddy with the production nonce CSP active (`ALLOW_LOCAL_MANUAL_TEST_PAYMENT=1` on `DOMAIN=localhost`, refused on any non-localhost `DOMAIN` in `startup-config.ts`), failing on any CSP console error or `securitypolicyviolation` event. Verified by `bash scripts/test-prod-csp-checkout.sh` (`1 passed`, `PROD_CSP_CHECKOUT: PASS`) and `startup-config.spec.ts`.
13. DONE -- Removed all serialized and rendered `placeholder` metadata (`tax_placeholder`, `shipping_placeholder`, `shipping_options[].placeholder`, `free_shipping_threshold.placeholder`, `site_statements.*.placeholder`, `(placeholder)` text) from browser responses in production across `apps/backend/src/lib/checkout-helpers.ts`, `apps/backend/src/lib/cart-quote.ts`, `apps/storefront/src/lib/checkout-server.ts`, `apps/storefront/src/lib/cart-server.ts`, `apps/storefront/src/app/checkout/page.tsx`, `apps/storefront/src/app/checkout/CheckoutSummary.tsx`, and `apps/storefront/src/app/layout.tsx`. Verified by `apps/storefront/src/lib/__tests__/checkout-placeholder.test.ts`, live check in `scripts/prod-local.sh`, and `prod-csp-checkout.spec.ts`.
14. DONE -- `cancelFulfilmentOrder` in `apps/backend/src/modules/fulfil/workflow.ts` treats `submitting` and `submit_unknown` (and any beyond-pending request missing `supplier_reference`) as "may be at the supplier", returning `status: "cancellation_needs_attention"` (HTTP 409) and never a confirmed cancellation. Verified by `apps/backend/src/modules/fulfil/__tests__/t08-fixes.spec.ts` (Item 14 / F2).
15. DONE -- Added `FulfilReroute` model (`Migration20261203070000.ts`) and updated `rerouteOrderToSupplier` + `resumeFulfilmentReroute` in `workflow.ts` to record durable reroute intent (`steps`, `status`) first, execute idempotently so crashes resume or park in `parked_needs_attention`, refuse reroute from `submitting` or `submit_unknown`, and never attach lines to requests whose status is beyond `pending`. Verified by `apps/backend/src/modules/fulfil/__tests__/t08-fixes.spec.ts` (Item 15 / F3, F12, F13).
16. DONE -- Every `fulfil_request.status` change goes exclusively through `FulfilModuleService.transitionRequestStatusAtomic` (wrapped by `transitionRequestStatus`), performing a database compare-and-set on expected status (and `claim_token`) and inserting `fulfil_audit_log` in the same atomic PostgreSQL CTE transaction. Verified by `node scripts/check-fulfil-status-updates.mjs` (`PASS`) and `apps/backend/src/modules/fulfil/__tests__/t08-fixes.spec.ts` (Item 16 / F4).
17. DONE -- Wrapped all adapter calls with `withHardTimeout` (`ADAPTER_CALL_TIMEOUT_MS = 30_000` < `STUCK_SUBMITTING_THRESHOLD_MS = 600_000`); added `lookupIsAuthoritative` to `FulfilAdapterCapabilities` (`MerchizeFulfilAdapter` declares `false`), and `recoverSubmitUnknownRequest` permits resubmission on `not_found` only when `lookupIsAuthoritative === true`. Verified by `apps/backend/src/modules/fulfil/__tests__/t08-fixes.spec.ts` (Item 17 / F5).
18. DONE -- Added `review_approved_print_file_key` and `review_approved_print_spec_hash` to `FulfilOrderLine` (`Migration20261203070000.ts`); `approveFulfilmentReview` reloads all lines and releases a `held_for_review` request only when every active line needing review is approved for its current print file, and `claimRequestForSubmission` / `transitionRequestStatusAtomic` enforces the exact same check inside the claim transaction. Verified by `apps/backend/src/modules/fulfil/__tests__/t08-fixes.spec.ts` (Item 18 / F10).
19. DONE -- `verifyOrderPaymentEligible` normalizes numeric/string/BigNumber amounts and compares net captured (or authorised per `fulfilOn`) amount against payable order total minus refunds; a shortfall parks the order in `FulfilOrderState` with `status: "needs_attention"` and `attention_reason: "payment_incomplete"`. Verified by `apps/backend/src/modules/fulfil/__tests__/t08-fixes.spec.ts` (Item 19 / F11).
20. DONE -- `recoverStuckFulfilment` queries orders from the last 30 days using `graphAllPaged` (paged, no fixed `take: 200` cutoff) and recovers paid orders with no fulfilment state (as well as incomplete preparations and interrupted reroutes). Verified by `apps/backend/src/modules/fulfil/__tests__/t08-fixes.spec.ts` (Item 20 / F14).
21. DONE -- Global pause (env fail-closed + DB `fulfil_setting`) and per-supplier pause (`pod_supplier.submissions_paused`) are checked inside the atomic submission claim transaction (`transitionRequestStatusAtomic` / `claimRequestForSubmission`) and re-verified immediately before `adapter.submit`. Verified by `apps/backend/src/modules/fulfil/__tests__/t08-fixes.spec.ts` (Item 21 / F15).
22. DONE -- `FulfilEmailOutbox` adds `claim_token` and `claimed_at` (`Migration20261203070000.ts`); `processShippedEmailOutbox` claims rows as `sending` before sending, marks `sent` after, and flags rows stuck in `sending` over 15 minutes (`EMAIL_OUTBOX_STUCK_SENDING_THRESHOLD_MS`) as `needs_attention` with an operator audit log without auto-resending. Verified by `apps/backend/src/modules/fulfil/__tests__/t08-fixes.spec.ts` (Item 22 / F26).

## Launch checklist update

- `scripts/generate-launch-checklist.mjs` now includes Section 6 listing all four deferred owner items (F25 secret manager/per-service credentials, F27 signed asset link lifetime/rotation policy, Medusa admin MFA & login throttling, and off-site encrypted backups/alerting/Ubuntu VM rehearsal). Verified with `node scripts/generate-launch-checklist.mjs --check` (`CHECKLIST: UP TO DATE`).

## Last 30 lines of `bash scripts/gate.sh`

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
INFO  lighthouse /: perf=100 lcp_ms=1222 cls=0.0
INFO  lighthouse /shop/mug: perf=98 lcp_ms=2290 cls=0.0
INFO  lighthouse /wreath-ornament-pprod_01M8VT8WKGJ222P81NN6BDPA70: perf=98 lcp_ms=2431 cls=0.0
PASS  lighthouse budget
PASS  production compose file is valid
PASS  no keys in production example env
PASS  production smoke test log

GATE: PASS
```

## Could not verify locally

- Clean deployment and Let's Encrypt TLS certificate issuance on a real remote Ubuntu server with public DNS (no remote server or domain provisioned yet).
- Live Stripe, PayPal, and Merchize API calls (no live payment or supplier keys configured; nothing sent to any supplier API).
- Off-site S3 backup upload and S3 bucket versioning enforcement (no remote S3 credentials configured; S3 manifest metadata and versioning notice verified locally via `scripts/test-backup-restore.sh`).
