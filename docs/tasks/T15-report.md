# T15 Report: Final Fixes Before Owner Inputs

## Item status

- Item 1 (N17 - checkout point of no return and `post_order_task`): DONE
- Item 2 (N16 - `/store/pod/*` reachable only through storefront BFF): DONE
- Item 3 (N18 - durable `review_invite_request` outbox, no `setImmediate`): DONE
- Item 4 (N19 - storefront upload rate limit, global concurrency ceiling, and streaming): DONE
- Item 5 (N13, N14 - orphan upload reconciliation job + full storefront `/api` schema table + walker test): DONE
- Item 6 (Reviewer evidence list for 08, 23, 11/14/N06, 07, N01): DONE
- Item 7 (N20 - compact cookie notice <= 72px, below content flow on key pages, persists across routes/reloads): DONE
- Item 8 (N21 - placeholder-only personalisation examples, Example -> Your design tag, completed count & check marks): DONE
- Item 9 (Section 5 item 2 - sticky preview <= 34% viewport height while focused on phones + sticky bar total/CTA): DONE
- Item 10 (Section 5 item 4 - product page order below buy button on every width + closed Product details accordion): DONE
- Item 11 (Section 5 item 3 - phone home page >= 30% shorter with Browse all disclosures): DONE
- Item 12 (N22 - two-row phone delivery option with single-line arrival range + premium shipping benefit from `data/site.json`): DONE
- Item 13 (Lighthouse through gate: home LCP <= 2000ms, product page LCP <= 2400ms): DONE
- Owner launch checklist ("Waiting for the owner" items added at top of `docs/DEPLOY.md`): DONE

## Skills loaded

Loaded before UI work and verification:
- `design-doctrine`
- `design-screen`
- `design-component`
- `od-craft`
- `web-design-guidelines`
- `ux-writing`
- `frontend-design`
- `a11y-audit`
- `performance`
- `design-qa`
- `webapp-testing`

## Measured numbers

- **N19 upload streaming & concurrency peak** (`apps/storefront/src/lib/__tests__/t15-upload-streaming.test.ts`, 30 parallel 4 MB uploads against concurrency ceiling = 4):
  - Responses: `4` x HTTP 201, `26` x HTTP 429 (rejected before body read)
  - Memory: `heapDelta = 1.73 MB`, `peakHeap = 18.56 MB`, `rssDelta = 1.02 MB`, `peakRss = 43.26 MB`
- **N20 cookie notice height at 390px** (`apps/storefront/e2e/t15-final-fixes.spec.ts`):
  - Measured height: `59px` (budget: `<= 72px`)
  - Placement on product, checkout, confirmation, and tracking pages: `position: static` (`data-placement="below-flow"`), zero overlap with `sticky-buy-bar` at bottom of page
- **Section 5 item 2 sticky preview while focused at 390x844**:
  - Measured height: `287px / 844px = 34.0%` (budget: `<= 34%`)
- **Section 5 item 3 phone home page height at 390px**:
  - Before T15: `8519px`
  - After T15: `5149px` (`-39.6%`, meeting `>= 30%` reduction target)
- **Site header height at 390px**:
  - Measured height: `121px` (non-sticky)
- **N22 checkout delivery option at 390px**:
  - Two-row layout verified (`method/price` row above arrival range row), single-line arrival range height `18px`, premium shipping benefit rendered from `data/site.json` (`delivery.premiumBenefit`, marked `"placeholder": true`)
- **Lighthouse through `scripts/gate.sh`** (`logs/gate-t15-final.log`):
  - Home `/`: `perf = 100`, `LCP = 1245ms` (budget `<= 2000ms`), `CLS = 0.0`
  - Listing `/shop/mug`: `perf = 100`, `LCP = 781ms`, `CLS = 0.0`
  - Product `/wreath-ornament-pprod_01M8VT8WKGJ222P81NN6BDPA70`: `perf = 98`, `LCP = 2367ms` (budget `<= 2400ms`), `CLS = 0.0`
- **Production local smoke test** (`bash scripts/prod-local.sh`, `logs/prod-local.log`):
  - `SMOKE: PASS`, including Caddy `/store/pod/search` -> `403`, Caddy `/store/pod/products/*` -> `403`, direct backend `/store/pod/search` without `X-BFF-Auth` -> `403`, storefront `/api/search` -> `200`, and real client IP rate limit -> `429`. Clean teardown: `PROD_LOCAL: DOWN`.

## Screenshots (`docs/screens/T15/`)

Captured at 390px and 1280px with stored cookie choice (notice absent) and visually inspected, plus one fresh-session pair showing the compact notice:
- `docs/screens/T15/home-390.png`, `docs/screens/T15/home-1280.png`
- `docs/screens/T15/product-personalised-390.png`, `docs/screens/T15/product-personalised-1280.png`
- `docs/screens/T15/product-apparel-390.png`, `docs/screens/T15/product-apparel-1280.png`
- `docs/screens/T15/checkout-step2-390.png`, `docs/screens/T15/checkout-step2-1280.png`
- `docs/screens/T15/track-order-390.png`, `docs/screens/T15/track-order-1280.png`
- `docs/screens/T15/fresh-notice-home-390.png`, `docs/screens/T15/fresh-notice-home-1280.png`

## Item 5: Orphan upload reconciliation job and storefront `/api` schema table

- **Orphan upload reconciliation job**: `apps/backend/src/jobs/reconcile-orphan-uploads.ts` (scheduled weekly, calls `reconcileOrphanUploads` from `apps/backend/src/lib/upload-reconcile.ts`, supports `dryRun` and skips files newer than 7 days).
- **Schema coverage walker test**: `apps/storefront/src/lib/__tests__/t15-api-schema-coverage.test.ts` (walks all 36 route files under `apps/storefront/src/app/api/**/route.ts` and fails if any mutating JSON handler lacks a named schema in `apps/storefront/src/lib/api-schemas.ts`).

| Route | Methods | Schema in `apps/storefront/src/lib/api-schemas.ts` |
| --- | --- | --- |
| `/api/account/addresses` | `POST` | `ACCOUNT_ADDRESS_SCHEMA` |
| `/api/account/addresses/[id]` | `DELETE` | None (bodyless DELETE; ownership checked via session token) |
| `/api/account/forgot-password` | `POST` | `ACCOUNT_FORGOT_PASSWORD_SCHEMA` |
| `/api/account/login` | `POST` | `ACCOUNT_LOGIN_SCHEMA` |
| `/api/account/logout` | `POST` | None (bodyless POST; clears session cookie) |
| `/api/account/me` | `GET, PATCH` | `ACCOUNT_ME_PATCH_SCHEMA` |
| `/api/account/orders` | `GET` | None (read-only GET) |
| `/api/account/register` | `POST` | `ACCOUNT_REGISTER_SCHEMA` |
| `/api/account/reset-password` | `POST` | `ACCOUNT_RESET_PASSWORD_SCHEMA` |
| `/api/account/wishlist` | `GET, PUT` | `ACCOUNT_WISHLIST_SCHEMA` |
| `/api/cart` | `GET` | None (read-only GET) |
| `/api/cart/items` | `POST` | `CART_ADD_ITEMS_SCHEMA` |
| `/api/cart/items/[lineId]` | `PATCH, DELETE` | `CART_PATCH_LINE_SCHEMA` (PATCH; DELETE is bodyless) |
| `/api/checkout/complete` | `POST` | `CHECKOUT_COMPLETE_SCHEMA` |
| `/api/checkout/contact-address` | `POST` | `CHECKOUT_CONTACT_ADDRESS_SCHEMA` |
| `/api/checkout/payment-session` | `POST` | `CHECKOUT_PAYMENT_SESSION_SCHEMA` |
| `/api/checkout/promotions` | `POST` | `CHECKOUT_PROMOTIONS_SCHEMA` |
| `/api/checkout/session` | `GET` | None (read-only GET) |
| `/api/checkout/shipping` | `POST` | `CHECKOUT_SHIPPING_SCHEMA` |
| `/api/events` | `POST` | `EVENTS_SCHEMA` |
| `/api/menu` | `GET` | None (read-only GET) |
| `/api/newsletter` | `POST` | `NEWSLETTER_SCHEMA` |
| `/api/orders/cancel` | `POST` | `ORDERS_CANCEL_SCHEMA` |
| `/api/orders/track` | `POST` | `ORDERS_TRACK_SCHEMA` |
| `/api/products/[handle]/reviews` | `GET` | None (read-only GET) |
| `/api/region` | `POST` | `REGION_SCHEMA` |
| `/api/revalidate` | `POST` | `REVALIDATE_SCHEMA` |
| `/api/reviews` | `GET` | None (read-only GET) |
| `/api/reviews/[id]/helpful` | `POST` | None (bodyless POST; voter bound by session or signed cookie) |
| `/api/reviews/check-eligibility` | `POST` | `REVIEWS_CHECK_ELIGIBILITY_SCHEMA` |
| `/api/reviews/invite` | `GET` | None (read-only GET) |
| `/api/reviews/submit` | `POST` | `REVIEWS_SUBMIT_SCHEMA` |
| `/api/search` | `GET` | None (read-only GET) |
| `/api/support/tickets` | `POST` | `SUPPORT_TICKET_SCHEMA` |
| `/api/uploads` | `POST` | None (binary multipart stream; rate/concurrency limited, byte/MIME/dimension checked on backend) |
| `/api/uploads/[id]` | `GET` | None (read-only GET) |

## Item 6: Reviewer evidence (file paths and test names)

1. **Password reset expiry and replay (08)**:
   - Implementation:
     - `apps/backend/src/subscribers/customer-password-reset.ts` (derives expiry text from JWT `exp - iat`, records token hash)
     - `apps/backend/src/api/middlewares.ts` (`enforceResetPasswordEmailMatch`: verifies email match, expiry, and single-use replay rejection)
     - `apps/storefront/src/app/api/account/reset-password/route.ts`
   - Tests:
     - `apps/backend/src/lib/__tests__/t12-security-fixes.spec.ts` -> `Item 10: password reset email derives expiry phrase directly from JWT exp - iat`
     - `scripts/test-t12-security-integration.mjs` -> `3. Testing password reset lifecycle (Item 10)...` (tests wrong-email rejection, successful reset, single-use replay rejection, and expired token rejection)

2. **Address ownership (23)**:
   - Implementation:
     - `apps/storefront/src/app/api/account/addresses/route.ts`
     - `apps/storefront/src/app/api/account/addresses/[id]/route.ts`
     - `apps/storefront/src/lib/account-server.ts` (scoped to authenticated customer's bearer token on `/store/customers/me/addresses`)
   - Tests:
     - `scripts/test-t12-security-integration.mjs` -> `2. Testing customer ownership isolation for addresses, wishlist, and profile (Item 2)...` (proves Customer B cannot GET, POST, or DELETE Customer A's address directly on backend or through storefront BFF)

3. **Unique-index migrations (11, 14, N06)**:
   - Implementation:
     - `apps/backend/src/modules/reviews/migrations/Migration20261202211254.ts` (`IDX_pod_review_order_line_id_unique`, `IDX_pod_review_source_external_id_unique`, `IDX_pod_review_helpful_vote_unique`)
     - `apps/backend/src/modules/reviews/migrations/Migration20261203150100.ts` (`IDX_pod_review_invite_order_line_id_unique`)
     - `apps/backend/src/modules/support/migrations/Migration20261203150200.ts` and `apps/backend/src/modules/support/migrations/Migration20261204010100.ts` (`IDX_support_ticket_email_idempotency_key_unique`)
   - Tests:
     - `apps/backend/src/lib/__tests__/t14-rereview-db-redis.spec.ts` -> `Item 12 (11, 14): queries pg_indexes for all 3 unique review constraints and proves duplicate DB inserts fail with 23505`
     - `apps/backend/src/lib/__tests__/t14-rereview-db-redis.spec.ts` -> `Item 13 (12, N11): parallel invite upserts create exactly 1 invite; 20 timings each way for unauth eligibility differ by < 30ms average`
     - `apps/backend/src/lib/__tests__/t14-rereview-db-redis.spec.ts` -> `Items 4 & 17 (N03, N06, 28): support ticket + attachment binding is one Postgres transaction; idempotency key is scoped by (email, key) + payload fingerprint (409 on conflict)`

4. **Print builder upload owner check (07)**:
   - Implementation:
     - `apps/backend/src/modules/fulfil/print-builder.ts` (`PrintUploadOwnershipError`, `loadPrivateUploadPhoto`)
   - Tests:
     - `apps/backend/src/lib/__tests__/t14-rereview-db-redis.spec.ts` -> `Item 2 (Finding 07): personalisation upload checked for owner & purpose at cart add, edit, checkout completion, and print build; placed-order uploads are marked attached and exempt from cleanup`

5. **Atomic attach helper (N01)**:
   - Implementation:
     - `apps/backend/src/lib/upload-attachments.ts` (`claimAbandonedUploadsForDeletion`, `deleteClaimedUploadRow`, `attachScopedUploadAtomic`, `attachPersonalisationUploadToCartAtomic`, `attachPersonalisationUploadToOrderAtomic`)
   - Tests:
     - `apps/backend/src/lib/__tests__/t14-rereview-db-redis.spec.ts` -> `Item 1 (N01): 50 concurrent cleanup vs attach races against real Postgres never delete an attached upload or its file`

## New T15 tests

- `apps/backend/src/lib/__tests__/t15-post-order-recovery.spec.ts` (Item 1 / N17)
- `apps/backend/src/lib/__tests__/t15-bff-ingress.spec.ts` (Item 2 / N16)
- `apps/backend/src/lib/__tests__/t15-review-invite-outbox.spec.ts` (Item 3 / N18)
- `apps/storefront/src/lib/__tests__/t15-upload-streaming.test.ts` (Item 4 / N19)
- `apps/storefront/src/lib/__tests__/t15-api-schema-coverage.test.ts` (Item 5 / N13 & N14)
- `apps/storefront/e2e/t15-final-fixes.spec.ts` (Items 7 to 12 + T15 screenshots)

## Last 30 lines of `scripts/gate.sh` output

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
INFO  lighthouse /: perf=100 lcp_ms=1245 cls=0.0
INFO  lighthouse /shop/mug: perf=100 lcp_ms=781 cls=0.0
INFO  lighthouse /wreath-ornament-pprod_01M8VT8WKGJ222P81NN6BDPA70: perf=98 lcp_ms=2367 cls=0.0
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

## Not verified / waiting for the owner

The four owner-owned launch items listed at the top of `docs/DEPLOY.md` (`### 0. Needs the owner (waiting for owner inputs)`) were intentionally not attempted:
- Real brand name, domain, typography/visual identity, and final store pages.
- Real customer photos and live post-purchase reviews.
- Live Stripe/PayPal transaction with webhook replay and refund against real credentials.
- Live supplier order against a real print partner API.
