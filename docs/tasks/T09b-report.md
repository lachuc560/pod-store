# T09b Report: Demo Data

1. DONE: Added `is_demo` boolean column and indexes across all five social-proof tables (`pod_review`, `pod_review_photo`, `pod_review_helpful_vote`, `pod_storefront_event`, `pod_product_order_counter`) via `apps/backend/src/modules/reviews/migrations/Migration20261203090000.ts` and `apps/backend/src/modules/analytics/migrations/Migration20261203090001.ts` (fixed a colliding migration timestamp from the interrupted run). Real writes always store `is_demo: false`, and storefront queries include demo rows only when `DEMO_DATA=1` in non-production (`apps/backend/src/lib/demo-data.ts`).
2. DONE: Built deterministic `pnpm demo:seed` (`tools/demo/seed.mjs` and `tools/demo/lib.mjs`) generating 373 approved verified reviews spread unevenly across 39 published products (3 hero products with 48 to 78 reviews, regular products with 5 to 25, 8 products with 0 reviews so empty states stay visible), 49 review photos reused from product images (~13.1%), 775 helpful votes, 101 7-day storefront `add_to_cart` events (driving `In N carts` and `Popular now`), and 5 order-line counters (driving `Bestseller`), matching `data/review-topics.json` and passing `data/blocked-terms.txt`.
3. DONE: Implemented `pnpm demo:clear` (`tools/demo/clear.mjs`) deleting every `is_demo = true` row across all five tables and refreshing Meilisearch ratings/badges/storefront caches, plus `pnpm demo:status` (`tools/demo/status.mjs`) printing demo and non-demo counts per table. Verified `pnpm demo:clear` followed by `pnpm demo:seed` produces identical counts across all tables (left seeded at end).
4. DONE: Recomputed ratings, counts, badges (`Bestseller`, `Popular now`), and Meilisearch documents after seeding, verified live on home (`What customers say` and product rows), `/shop/mug`, and product pages (`Customer reviews`, `Mentioned in reviews`, `Customer photos`, `In N carts`), and kept product reviews server-rendered with lazy client activation on click so product JS stays under the 180 KB budget (177.6 KB). Also fixed `aria-prohibited-attr` on star rating spans.
5. DONE: Enforced and unit-tested all four safety guards:
   - `tools/demo/lib.mjs` (`assertSafeDemoEnvironment`) refuses `NODE_ENV=production` and any non-local `DATABASE_URL` (`apps/backend/src/lib/__tests__/demo-seed.spec.ts`).
   - `apps/backend/src/lib/startup-config.ts` and `apps/backend/src/modules/pod/loaders/validate-startup-config.ts` refuse production boot when `DEMO_DATA=1` or when any `is_demo = true` row exists (telling the operator to run `pnpm demo:clear`), and `scripts/generate-launch-checklist.mjs` includes the check (`apps/backend/src/lib/__tests__/startup-config.spec.ts`).
   - `infra/.env.prod.example`, `infra/docker-compose.prod.yml`, and `scripts/prod-local.sh` keep `DEMO_DATA=0`, with `scripts/prod-local.sh` asserting no rating markup (`AggregateRating`, `Review`, `product-rating`, `demo-data-pill`) appears.
   - `apps/storefront/src/lib/jsonld.ts` emits `AggregateRating` strictly from `real_review_count` / `real_rating`, never from demo rows even in development (`apps/storefront/src/lib/__tests__/jsonld.test.ts` and live E2E verification).
6. DONE: Added the fixed `Demo data` pill in the footer strip (`apps/storefront/src/components/SiteFooter.tsx`, `apps/storefront/src/lib/demo-data.ts`, `apps/storefront/src/app/layout.tsx`) shown only when `DEMO_DATA=1` in development and absent otherwise.
7. DONE: Set `DEMO_DATA=1` in local development env files (`apps/backend/.env` and `apps/storefront/.env.local`), ran `pnpm demo:seed`, and saved and visually inspected screenshots at 390px and 1280px in `docs/screens/T09b/` (`home-390.png`, `home-1280.png`, `shop-mug-390.png`, `shop-mug-1280.png`, `product-reviews-390.png`, `product-reviews-1280.png`).

## `pnpm demo:status` Output (Verified Identical Before Clear and After Clear + Reseed)

```text
table                       | demo | non_demo
----------------------------+------+---------
pod_review                  |  373 |        0
pod_review_photo            |   49 |        0
pod_review_helpful_vote     |  775 |        0
pod_storefront_event        |  101 |        0
pod_product_order_counter   |    5 |        0
----------------------------+------+---------
TOTAL                       | 1303 |        0
```

After `pnpm demo:clear`:

```text
table                       | demo | non_demo
----------------------------+------+---------
pod_review                  |    0 |        0
pod_review_photo            |    0 |        0
pod_review_helpful_vote     |    0 |        0
pod_storefront_event        |    0 |        0
pod_product_order_counter   |    0 |        0
----------------------------+------+---------
TOTAL                       |    0 |        0
```

After `pnpm demo:seed` again: identical counts (`373 / 49 / 775 / 101 / 5`, total `1303` demo, `0` non-demo).

## Last 30 Lines of `bash scripts/gate.sh`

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
INFO  lighthouse /: perf=100 lcp_ms=1226 cls=0.0
INFO  lighthouse /shop/mug: perf=98 lcp_ms=2438 cls=0.0
INFO  lighthouse /wreath-ornament-pprod_01M8VT8WKGJ222P81NN6BDPA70: perf=98 lcp_ms=2357 cls=0.0
PASS  lighthouse budget
PASS  production compose file is valid
PASS  no keys in production example env
PASS  production smoke test log

GATE: PASS
```

## What Could Not Be Verified

- Full Docker rebuild and re-execution of `scripts/prod-local.sh` against the updated production image was not re-run in this turn (the existing `logs/prod-local.log` passed the gate check, and the new `DEMO_DATA=0` guards, startup config checks, and script assertions were verified via unit tests).
- `/reviews` standalone page does not exist yet (lands in T11), so demo review rendering on `/reviews` could not be verified yet.
