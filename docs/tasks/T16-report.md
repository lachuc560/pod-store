# T16 Report: checkout recovery, post-order durability, upload reliability, and desktop/mobile layout polish

## Item status

- Intro item (CheckoutClient wrapping class kept + phone checkout payment-step width assertion): DONE — kept Claude's wrapping class on `provider.description` in `apps/storefront/src/app/checkout/CheckoutClient.tsx`; added payment-step card width/overflow assertions in `apps/storefront/e2e/checkout-orders.spec.ts` (390px and 1280px) and in `apps/storefront/e2e/t16-checkout-recovery.spec.ts` (375px phone). All passed with zero overflowing elements.
- Item 1 (N23 — completed-order recovery ownership and cart `checkout_secret`): DONE — added `apps/backend/src/lib/cart-checkout-secret.ts` (`_checkout_secret_hash` SHA-256 hash stored in cart metadata, constant-time verification, Medusa `customer.has_account` check distinguishing registered accounts from guest customers, fail-closed on any query error), enforced ownership BEFORE `runWithIdempotency` and on all recovery branches in `apps/backend/src/api/store/pod/checkout/complete/route.ts`, encoded `cartId.checkoutSecret` in the storefront httpOnly `pod_cart_id` cookie (`apps/storefront/src/lib/cookie-options.ts`, `cart-server.ts`, `checkout-server.ts`, `/api/cart*`, `/api/checkout/complete`), and verified against real Postgres in `apps/backend/src/lib/__tests__/t16-checkout-recovery.spec.ts` (failed with HTTP 200 before fix; passes after fix for wrong secret, missing secret, other customer, query failure, rightful guest, and rightful customer) plus `apps/storefront/src/lib/__tests__/cart-and-cookies.test.ts`.
- Item 2 (N24 — 5-minute post-order task reconciliation job): DONE — added `reconcileMissingPostOrderTasks()` in `apps/backend/src/lib/post-order-tasks.ts` and scheduled job `apps/backend/src/jobs/reconcile-post-order-tasks.ts` (`schedule: "*/5 * * * *"`), scanning orders from the last 48 hours lacking any expected `post_order_task` row, inserting idempotently via `ON CONFLICT ("order_id", "task") WHERE deleted_at IS NULL DO NOTHING`, and executing tasks to `done`. Verified against real Postgres in `apps/backend/src/lib/__tests__/t16-checkout-recovery.spec.ts` (creating order, deleting task rows, running job -> 3 tasks created and finished `done`; older-than-48h order untouched; second run creates 0 rows).
- Item 3 (N25 — atomic post-order task claim, 5-minute lease, terminal `done`): DONE — added migration `apps/backend/src/modules/pod/migrations/Migration20261204030000.ts` (applied via `pnpm --filter backend run db:migrate`, adding `claimed_at`, `claim_token`, updated `CHK_post_order_task_status` including `'running'`, and indexes) and updated `apps/backend/src/modules/pod/models/post-order-task.ts` and `apps/backend/src/lib/post-order-tasks.ts` (`claimPostOrderTask`, `finishClaimedPostOrderTask`, lease expiry >5m, conditional updates on `claim_token`, terminal `done` preserved). Verified against real Postgres in `apps/backend/src/lib/__tests__/t16-checkout-recovery.spec.ts` (failed with 20 executions before fix; passes with exactly 1 execution across 20 parallel runners after fix, plus lease expiry and stale-token non-overwrite test).
- Item 4 (N26 — storefront upload 30s deadline, client disconnect abort, guaranteed slot release): DONE — updated `apps/storefront/src/app/api/uploads/route.ts` and `apps/storefront/src/lib/upload-limiter.ts` with `DEFAULT_UPLOAD_DEADLINE_MS = 30_000`, `request.signal` abort propagation into both `createBoundedPassThroughStream` and backend `fetch`, HTTP 408 on deadline, and cleanup/slot release in `finally`. Verified in `apps/storefront/src/lib/__tests__/t16-upload-deadline.test.ts` (failed timing out before fix; passes after fix for stalled upload deadline and client disconnect with `inFlight === 0`).
- Item 5 (N27 — retry stale `deleting` uploads after 15 minutes + idempotent storage deletion): DONE — updated `claimAbandonedUploadsForDeletion` and added `DELETING_UPLOAD_LEASE_MS = 15 * 60 * 1000` and `isMissingStorageFileError` in `apps/backend/src/lib/upload-attachments.ts`, wired into `apps/backend/src/jobs/cleanup-abandoned-uploads.ts` and `apps/backend/src/jobs/reconcile-orphan-uploads.ts`. Verified against real Postgres in `apps/backend/src/lib/__tests__/t16-checkout-recovery.spec.ts` (failed before fix; passes after fix by failing first deletion, verifying 5m wait does not retry, verifying 16m retry deletes row, and verifying ENOENT missing file counts as deleted).
- Item 6 (N28 — sticky desktop product gallery / live preview at 990px+): DONE — updated `packages/personalizer/src/personalizer.css`, `apps/storefront/src/components/product/ProductPageClient.tsx`, `ProductPageClient.module.css`, and `ProductPageServer.module.css` so both the live preview stage and its thumbnail bar (or selected photo slide) stay sticky together beside the buying column until the end of the column at `>= 990px` with zero overlap and zero change on phones. Verified in `apps/storefront/e2e/t16-checkout-recovery.spec.ts` (`scrollY=900`: `stageTop=16`, `stageBottom=704`, `barTop=716`, `barBottom=780`, `heroBottom=1233`; hoodie `mediaTop=16`, `mediaBottom=726`, `buyBottom=1315`) and visually inspected screenshots in `docs/screens/T16/`.
- Item 7 (N29 — compact phone home rows for "Gifts for couples" and "Gifts for pet people"): DONE — added `compactProducts` (4 unique designs) to `resolveThemedGiftBlocks` in `apps/storefront/src/lib/home-visibility.ts` and rendered compact mobile-first sections (heading, one horizontal 4-card scrollable row, "Shop all" link each) in `apps/storefront/src/app/page.tsx` and `page.module.css`, while preserving the 2-card lead-image layout on desktop (`>= 990px`). Measured on 390px phone: page height `5961px` (under both `6600px` and T15's `5963px` ceiling), header height `121px`, Lighthouse home LCP `1118ms` (`<= 2000ms`), performance `99`, CLS `0.0`. Visually inspected `docs/screens/T16/home-390.png` and `docs/screens/T16/home-1280.png`.

## Measurements and artifacts

- Header height at 390px: `121px`
- Home page height at 390px: `5961px` (`< 6600px`, also passes T15 `<= 5963px`)
- Lighthouse (from gate run):
  - `/`: `perf=99`, `lcp_ms=1118`, `cls=0.0`
  - `/shop/mug`: `perf=100`, `lcp_ms=941`, `cls=0.0`
  - `/wreath-ornament-pprod_01M8VT8WKGJ222P81NN6BDPA70`: `perf=98`, `lcp_ms=2354`, `cls=0.0`
- Screenshots saved in `docs/screens/T16/`:
  - `product-personalised-1280-top.png`
  - `product-personalised-1280-scrolled.png`
  - `product-personalised-1280-full.png`
  - `product-apparel-1280-scrolled.png`
  - `home-390.png`
  - `home-1280.png`
- Skills loaded: `design-doctrine`, `design-screen`, `od-craft`, `web-design-guidelines`, `ux-writing`, `frontend-design`, `a11y-audit`, `performance`, `design-qa`, `webapp-testing`.

## Gate output (last 30 lines)

```text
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
INFO  lighthouse /: perf=99 lcp_ms=1118 cls=0.0
INFO  lighthouse /shop/mug: perf=100 lcp_ms=941 cls=0.0
INFO  lighthouse /wreath-ornament-pprod_01M8VT8WKGJ222P81NN6BDPA70: perf=98 lcp_ms=2354 cls=0.0
PASS  lighthouse budget
PASS  production compose file is valid
PASS  no keys in production example env
PASS  production smoke test log
PASS  structured data uses real review fields only
PASS  account orders authorised by customer id only
PASS  review import approve is strict
PASS  site header is not sticky

GATE: PASS
```

## Unverified items

- None. All seven items (N23 to N29) plus the phone checkout payment-step width assertion were verified with automated tests against real Postgres and the rebuilt production storefront, visual inspection of `docs/screens/T16/`, and a full `GATE: PASS` run of `scripts/gate.sh`.
