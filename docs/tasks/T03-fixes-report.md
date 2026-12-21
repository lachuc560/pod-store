# T03 Fixes Report

1. DONE — Marked every unconfirmed customer promise in `data/site.json` (ship-from wording, "30-day reprint or refund", holiday order-by date, "30-Day Guarantee" footer link, and payment methods list) with `"placeholder": true`, and restricted `paymentMarks.items` to Visa, Mastercard, American Express, and PayPal (removed Discover and Apple Pay) (`apps/storefront/src/lib/__tests__/site-data.test.ts`; `apps/storefront/e2e/storefront.spec.ts`).
2. DONE — Home product rows (and listing empty-state popular rows) fetch and render 6 cards on phones for even 2-column rows with no lone card on the last line, while hiding the 6th card from 990px so desktop stays 5 cards per row (`apps/storefront/src/app/__tests__/page.test.tsx`; `apps/storefront/e2e/storefront.spec.ts`).
3. DONE — Top trust strip on phones renders one full statement at a time with natural line wrapping and 5-second rotation (disabled when `prefers-reduced-motion: reduce`), with no clipping or ellipsis (`apps/storefront/e2e/storefront.spec.ts`).
4. DONE — Removed the stray `"Shopping POD Store in United States (USD)."` line above the footer on the home page (`apps/storefront/src/app/__tests__/page.test.tsx`; `apps/storefront/e2e/storefront.spec.ts`).
5. DONE — Added `newsletter_subscriber` model (`email` unique, `consented_at`, `source`) to the `pod` module with DB migration (`Migration20261202172433.ts`), updated `POST /store/pod/newsletter` to validate and write to Postgres, deleted `apps/backend/uploads/newsletter-subscribers.json`, and made duplicate sign-ups return the exact same HTTP 200 response without creating a second row or revealing email existence (`apps/backend/src/api/store/pod/newsletter/__tests__/route.spec.ts`; `apps/storefront/e2e/storefront.spec.ts`; verified single row in Postgres `newsletter_subscriber` table after duplicate E2E submission).
6. DONE — Updated storefront search/product types, `formatShipFrom`, `ProductCard`, `ListingView`, and `Pagination` to handle `ship_from` as `string[]`, `has_more`, `total_is_exact`, and `available`, rendering "Ships from" only when values exist (`apps/storefront/src/ui/__tests__/ProductCard.test.tsx`).
7. DONE — Gate check lessons recorded below.

## Gate Lessons

- All gate checks passed cleanly on the first full run once `pnpm-lock.yaml` was updated for `csv-parse` and the `pod` module migration (`Migration20261202172433.ts`) backfilled `cost_minor` from `base_cost` before enforcing `NOT NULL`.
- Worth noting for future schema migrations: `medusa db:generate` emits `DROP COLUMN base_cost` followed by `ADD COLUMN cost_minor integer NOT NULL`, which fails on a non-empty Postgres table unless the generated migration is edited to add nullable -> backfill -> `SET NOT NULL` -> drop old column.

## Last 30 lines of gate output

```
PASS  typecheck
PASS  tests
PASS  build
PASS  apps/backend has typecheck, test, build scripts
PASS  apps/storefront has typecheck, test, build scripts
PASS  compose config
PASS  dev-up
PASS  backend health (http://localhost:59000/health)
PASS  pod health route (http://localhost:59000/store/pod/health)
PASS  admin app (http://localhost:59000/app)
PASS  storefront home (http://localhost:58000/)
PASS  docker postgres healthy
PASS  docker redis healthy
PASS  docker meilisearch healthy
PASS  catalog validate
PASS  catalog import live
PASS  import is idempotent
PASS  search reindex
PASS  search returns 30+ products with facets
PASS  no drafts in search
PASS  blocked terms list has 150+
PASS  rendered page checks
PASS  kit emoji check
PASS  kit native select lint
PASS  storefront e2e
PASS  T03 screenshots saved

GATE: PASS
```

## Notes / Anything not verified

- Everything in `T03-fixes.md` was verified live through `bash scripts/gate.sh` (unit tests, rendered page checks at 320px/390px/1280px, kit emoji/select lints, and Playwright E2E at 390px and 1280px) plus direct Postgres verification of `newsletter_subscriber`.
