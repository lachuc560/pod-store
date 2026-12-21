# T09 Report: livelier product cards, real social proof, review import

## Item status

1. DONE — Backend badge computation (`apps/backend/src/lib/product-badges.ts`) computes `badge`, `published_at`, `orders_30d`, and `carts_7d` in priority order (`Sample design` > `Bestseller` > `Popular now` > `New` > seasonal from `data/site.json`), stores them on search documents during reindex/sync/reconcile, and refreshes them hourly via `apps/backend/src/jobs/refresh-product-badges.ts`. Cards render at most one top-left solid-background badge directly from backend data.
2. DONE — Rating row (`apps/storefront/src/ui/Rating.tsx`) renders 5 SVG stars in 0.5 steps with `aria-label` `"<score> out of 5 from <count> review(s)"` and count under the card title only when approved reviews exist. `rating_avg` and `rating_count` live in the search document and sync immediately when reviews are moderated or deleted. Grids pass `reserveRatingSlot` only when at least one card in the row has a rating so unrated rows have zero empty gap while mixed rows align cleanly.
3. DONE — Delivery promise line replaces plain `Ships from <country>` on cards with a truck SVG icon and `Arrives by <date>` (in `--color-feedback-success-text`, with `Before <Holiday>` wording when latest arrival is at least one day before the active holiday in `data/site.json`), computed from `computeDeliveryEstimate` for the request country in `/store/pod/search`; falls back to `Ships from <country>` when no estimate exists and never invents a date.
4. DONE — Price row (`apps/storefront/src/ui/Price.tsx`) keeps price and compare-at, displays `Save $X.XX` next to `-X%` only when compare-at exists, and renders a `Free shipping` chip when the product price alone reaches `free_shipping_threshold` in `data/shipping.json` ($75 USD, marked placeholder).
5. DONE — Options hint renders colour dots for product or personaliser ink colours (capped at 5 with `+N` overflow, decorative dots with screen-reader text alternative) plus short option text such as `2 sizes`, `6 sizes`, or `2 sizes, 3 lettering styles`, extracted on the backend into `colour_swatches` and `option_hint`.
6. DONE — On hover-capable desktop devices (`@media (hover: hover) and (pointer: fine) and (min-width: 768px)`), a lazy-loaded second image crossfades in with zero layout shift and a `Personalise` link slides up to `/<slug>-p<id>#personalise`, focusing the personaliser on arrival. On touch/mobile devices neither appears. `WishlistButton` persists filled state and `aria-pressed` in `localStorage`.
7. DONE — Listing pages (`ListingView`) show a slim factual strip above the grid with up to three true facts (design count, `Personalised free` when all items in the listing are personalised, and earliest real holiday order-by date such as `Order by Dec 10 for Christmas`) plus quick occasion filter chips with small real thumbnails.
8. DONE — Home page fetches `GET /store/pod/reviews/recent` and renders `What customers say` (up to 6 approved reviews with first name and last initial, product thumbnail, date, customer photo if any) only when at least 3 approved reviews exist. Product page `ProductReviewsSection` gains a scrollable customer photos row and per-review `Verified purchase` or `Verified on <source>` labels.
9. DONE — Added `tools/reviews/import.mjs` reading `data/reviews/import/*.csv` (dry run by default, `--live` writes via authenticated admin API, `pending` unless `--approve`, requires `source` plus `source_url` or `order_ref`, idempotent by `(source, order_ref or source_url)`), migration `Migration20261203080000.ts` adding `source`, `source_url`, `order_ref`, `reviewed_at` to `pod_review`, `data/reviews/README.md` with the real-reviews-only statement, and header-only `data/reviews/import/example.csv`. Tests use fixtures under `tools/reviews/test/fixtures/`.
10. DONE — Product detail endpoint (`GET /store/pod/products/[handle]`) computes the same backend `badge` using `computeLiveBadgeForProduct`, `ProductPageClient` renders the matching badge, and the T07 `In X carts in the last 24 hours` counter keeps its existing threshold.
11. DONE — `/dev/ui` showcases `ProductCard` in all states: no badge, all 5 badges (`Sample design`, `Bestseller`, `Popular now`, `New`, `Holiday pick`), with and without rating (both mixed-row alignment and unrated row), with and without compare-at, `Free shipping` chip, long title clamping, one image vs two images, delivery estimate with/without holiday, and no delivery estimate fallback.
12. DONE — Added unit tests for badge priority/thresholds (`apps/backend/src/lib/__tests__/product-badges.spec.ts`), review import validation and idempotency (`tools/reviews/test/import.test.mjs` and `apps/backend/src/modules/reviews/__tests__/review-import.spec.ts`), rating/delivery/price/options-hint/reviewer formatting (`apps/storefront/src/ui/__tests__/ProductCard.test.tsx`), and home reviews threshold (`apps/storefront/src/app/__tests__/page.test.tsx`). Added Playwright E2E tests (`apps/storefront/e2e/t09-lively-cards-reviews.spec.ts`) at 390px and 1280px covering desktop hover image + `Personalise` CTA focus, mobile suppression, wishlist persistence, and live API fixture review create -> approve -> card stars verification -> delete cleanup.

## Badges appearing on the current catalogue

Measured against the live reindexed search endpoint (`GET /store/pod/search?q=&limit=100`, 39 indexed products with `DEMO_CATALOG=1`):

- `Sample design`: **2 products** (`pine-ridge-classic-hoodie`, `pine-ridge-classic-sweatshirt`) — both carry `design.demo = true`, which has highest priority.
- `New`: **37 products** (all 37 non-demo keepsake products, e.g. `wreath-ornament`, `garden-mug`, `plaque-plaque`) — all were first published on Dec 2–3, 2026, within `badges.newDays = 21` days of the current date (2026-12-03), and `New` outranks the seasonal badge.
- `Bestseller`: **0 products** — maximum `orders_30d` across the catalogue is `0` (threshold `badges.bestsellerMinOrders = 5`).
- `Popular now`: **0 products** — maximum `carts_7d` across the catalogue is `0` (threshold `badges.popularMinCarts = 5`).
- `Holiday pick` (seasonal): **0 products currently** — although the Christmas window (`2026-11-01` to `2026-12-25`) is active and 22 products carry the `christmas` occasion tag, all 37 non-demo products currently qualify for the higher-priority `New` badge. Once a product passes 21 days from publication inside the seasonal window, `Holiday pick` applies automatically.

## Database review count and screenshots

- Database `pod_review` row count after full gate run and test cleanup: **0** (verified directly via `SELECT count(*) FROM pod_review;`).
- Screenshots saved in `docs/screens/T09/`: `home-390.png`, `home-1280.png`, `shop-mug-390.png`, `shop-mug-1280.png`, and `shop-mug-1280-hover.png`.

## Last 30 lines of gate output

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
INFO  lighthouse /: perf=100 lcp_ms=1224 cls=0.0
INFO  lighthouse /shop/mug: perf=98 lcp_ms=2383 cls=0.0
INFO  lighthouse /wreath-ornament-pprod_01M8VT8WKGJ222P81NN6BDPA70: perf=98 lcp_ms=2361 cls=0.0
PASS  lighthouse budget
PASS  production compose file is valid
PASS  no keys in production example env
PASS  production smoke test log

GATE: PASS
```

## Notes and unverified items

- Automated gates and Lighthouse prove tokens, WCAG contrast, accessibility, mobile layout, speed budgets (`/` 100 / 1224ms, `/shop/mug` 98 / 2383ms, product 98 / 2361ms, CLS 0.0, product JS 179.2 KB <= 180 KB), and functional E2E flows; they do not prove subjective visual taste.
- `Bestseller`, `Popular now`, and `Holiday pick` badges were verified in unit tests and `/dev/ui`, while the live catalogue currently exhibits `Sample design` (2) and `New` (37) due to zero real paid orders/cart events and recent publish dates.
- Home page `What customers say` rendering with >= 3 approved reviews was verified via unit tests (`apps/storefront/src/app/__tests__/page.test.tsx`); live home renders without it because the database holds 0 real reviews.
