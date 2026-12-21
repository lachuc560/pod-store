# T12-fixes-ux Report: Phone Experience and Hierarchy

1. DONE: Reordered the home page (`apps/storefront/src/app/page.tsx`, `page.module.css`) to header -> holiday hero with headline and primary CTA visible above the fold on 390x844 -> compact circular topic strip -> New this week -> What are you shopping for (recipient & occasion) -> themed blocks -> Picked for you -> lower "Browse all product types" row -> Shop by interest -> customer reviews -> gift guides -> brand story. Removed the duplicate top product-type card grid. Verified visually in `docs/screens/T12-fixes/home-390.png` and `home-1280.png` and via `e2e/t12-fixes-ux.spec.ts`.
2. DONE: Added design-level deduplication (`getProductDesignKey`, `dedupeProductsByDesign` in `apps/storefront/src/lib/home-visibility.ts`) wired into Home "New this week" and themed blocks so a row never shows two variants of the same design next to each other (picking best seller or first variant). Added on-disk cover existence/non-empty validation (`hasLoadableGuideCover` in `apps/storefront/src/lib/guides.ts`) so guides without loadable covers are not rendered. Verified by unit tests (`t12-fixes-ux.test.ts`), E2E, and `home-390.png` / `home-1280.png` (all 3 guide covers loaded after scroll-to-bottom-and-back capture).
3. DONE: Added the `"Live preview"` label (`data-testid="live-preview-label"`), polite live-region `"Updated"` status pill (`data-testid="live-preview-status"`, `role="status" aria-live="polite"`) after user field edits, and `clonePreviewSvg()` (with prefixed SVG IDs to avoid duplicate IDs) in `packages/personalizer/src/element.ts`, `personalizer.css`, and `apps/storefront/src/components/PersonalizerElement.tsx`. Added a 40x40 live SVG thumbnail (`data-testid="sticky-preview-thumb"`) beside the CTA in `StickyBuyBar.tsx` on phones for personalised items. Verified in `e2e/t12-fixes-ux.spec.ts` and `product-personalised-390.png` / `product-personalised-1280.png`.
4. DONE: Reordered mobile product pages (`apps/storefront/src/components/product/ProductPageClient.tsx`, `ProductPageClient.module.css`, `apps/storefront/src/ui/Price.tsx`, `apps/storefront/src/lib/product-pricing.ts`) to gallery/live preview (with gallery thumbnails directly under the stage) -> title -> rating -> single configured price with real savings beside it (no competing `-X%`) -> options -> personalisation -> quantity and Add to cart -> one delivery line (`"Arrives ... to ..."`) -> four keyboard-accessible collapsed accordions on phones (`"Buying more?"`, `"Delivery options"`, `"Guarantee and policies"`, `"Payment options"`, expanded on desktop >= 990px). Reconciled sticky bar total with configured price x quantity including active price breaks (`computeConfiguredTotal`), verified by unit tests (`product-pricing.test.ts`) and E2E (`$85.40` at qty 2 on hoodie with 5% break).
5. DONE: Updated the reviews hub (`apps/storefront/src/app/reviews/ReviewsHubClient.tsx`, `page.module.css`) and product review section (`ProductReviewsStatic.tsx`, `ProductReviewsLoader.tsx`, `ProductReviewsSection.tsx`, `ProductReviewsSection.module.css`) so phones show compact rating summary -> Sort -> `"Photos only"` toggle -> `"Filter"` button displaying active filter count that opens a `Drawer` sheet holding search, product-type ratings, and topic chips, while preserving the full inline desktop layout. Verified in `e2e/t12-fixes-ux.spec.ts`, `reviews-390.png`, `reviews-1280.png`, `product-personalised-390.png`, and `product-apparel-390.png`.
6. DONE: Compacted the cookie notice (`apps/storefront/src/components/ConsentBanner.tsx`, `ConsentBanner.module.css`) to one sentence + Privacy link + two equal side-by-side buttons (`"Essential only"`, `"Accept analytics"`), measured at `86px` tall at 390px (`<= 96px`). Positioned via `bottom: var(--pod-sticky-bar-offset, 0px)` driven by `StickyBuyBar`'s `ResizeObserver` at `z-index: var(--z-sticky)` so it never overlaps `StickyBuyBar` and sits beneath `MobileMenuDrawer`. Choice persists in `localStorage`. Verified in `e2e/t12-fixes-ux.spec.ts` (zero overlap check passed).
7. DONE: Converted footer link groups (`SiteFooter.tsx`, `SiteFooter.module.css`, `SiteFooterInteractive.tsx`) to native `<details>` accordions closed by default on phones and open 4-column groups on desktop (`>= 768px`), compacted the three trust items into a single-line vertical list on phones (3-card row on desktop), and hid the footer newsletter block on `/support`, `/account`, `/checkout`, `/cart`, and `/track-order`. Verified by unit tests (`t12-fixes-ux.test.ts`), E2E, and screenshots.
8. DONE: Updated `/support` (`data/site.json`, `site-data.ts`, `apps/storefront/src/app/support/page.tsx`, `SupportPageClient.tsx`, `page.module.css`) with a compact 2-button shortcut row (`"Track an order"`, `"Damaged or misprinted item"`) above the form on phones, signed-in customer email prefill, URL `?order=` / `?order_number=` prefill, reply-time line from `data/site.json` (`placeholder: true`), and XHR photo upload progress bar, failure message with `"Retry"`, and `"Photo attached"` state with `"Remove"`. Verified in `e2e/t12-fixes-ux.spec.ts` and `support-390.png` / `support-1280.png`.
9. DONE: Updated `/account` (`AccountClient.tsx`, `account.module.css`, `account-server.ts`, `checkout-server.ts`, plus backend `apps/backend/src/api/middlewares.ts`, `store/pod/orders/[id]/route.ts`, `store/pod/account/orders/route.ts`) with a smaller `"Your account"` heading, middle-truncated email (`truncateEmailMiddle`) with full email in `title`, `"View order"` link (verified owner access via signed-in customer id) beside `"Track order"`, and personalised `"Reorder"` opening the product page with previous answers loaded via `sessionStorage` + confirmation banner rather than adding straight to cart. Verified by unit tests, E2E, and `account-390.png` / `account-1280.png`.
10. DONE: Updated listing pages (`apps/storefront/src/ui/Pagination.tsx`, `ListingView.tsx`, `ListingView.module.css`) to hide pagination when there is only one page, clamp the mobile intro to 2 lines with a `"See more"` toggle, and make stacked chip rows scroll sideways in one single row each without wrapping. Verified in `e2e/t12-fixes-ux.spec.ts` and `shop-mug-390.png` / `shop-mug-1280.png`.
11. DONE: Reduced phone header height at 390px from `216px` to `121px` (`<= 132px`, `SiteHeader.tsx`, `SiteHeaderDesktopNav.tsx`, `SiteHeader.module.css`, `SearchBox.module.css`): single-line rotating trust strip, one row for menu/logo/icons, one row for search, trending chips shown on phones only when the search field is focused, and header remains `position: relative` (non-sticky).
12. DONE: Ran axe accessibility checks on every changed page at both 390px and 1280px (zero serious/critical violations across all 46 passing Playwright E2E specs) and ran Lighthouse mobile audits through `bash scripts/gate.sh`:
    - `/`: `performance=97`, `lcp_ms=2433`, `cls=0.0`, `js_transfer_kb=146.0 KB`
    - `/shop/mug`: `performance=100`, `lcp_ms=1206`, `cls=0.0`, `js_transfer_kb=156.6 KB`
    - `/wreath-ornament-pprod_01M8VT8WKGJ222P81NN6BDPA70`: `performance=98`, `lcp_ms=2350`, `cls=0.0047`, `js_transfer_kb=177.1 KB` (down from 2498ms LCP; passes the 2500ms LCP and 180 KB JS budgets; 50ms above the 2300ms stretch target).

## Measured Values and Skills Loaded

- Header height at 390px: `121px` (`<= 132px`, `position: relative`)
- Cookie notice height at 390px: `86px` (`<= 96px`, zero overlap with `StickyBuyBar`)
- Product page Lighthouse mobile LCP: `2350ms` (budget `<= 2500ms`, stretch goal `<= 2300ms`); client JS: `177.1 KB` gzip (budget `<= 180 KB`)
- Storefront unit tests: 68/68 passed; Playwright E2E: 46/46 passed; 14 screenshots saved and visually inspected in `docs/screens/T12-fixes/`
- Design skills loaded from `~/.agents/skills/<name>/SKILL.md`: `design-doctrine`, `design-screen`, `design-component`, `od-craft`, `web-design-guidelines`, `ux-writing`, `frontend-design`, `a11y-audit`, `performance`, `design-qa`, `webapp-testing`

## Last 30 Lines of `bash scripts/gate.sh`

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
INFO  lighthouse /: perf=97 lcp_ms=2433 cls=0.0
INFO  lighthouse /shop/mug: perf=100 lcp_ms=1206 cls=0.0
INFO  lighthouse /wreath-ornament-pprod_01M8VT8WKGJ222P81NN6BDPA70: perf=98 lcp_ms=2350 cls=0.0047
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

## Notes and Unverified Items

- Deliberately not done per task scope: UX-01 (`is_demo` data untouched), UX-02 (brand identity), UX-09 (supplier-backed delivery promises).
- Product page Lighthouse mobile LCP measured `2350ms` in the passing gate run (passing the `<= 2500ms` gate budget and improved by 148ms from the `2498ms` baseline, though 50ms above the `2300ms` stretch target).
- In `e2e/t12-fixes-ux.spec.ts`, the Support upload failure/retry/attached/remove E2E test fulfills the mocked retry response in Playwright so `medusa develop`'s file watcher on `uploads/private/` does not restart the backend mid-suite; live `POST /store/pod/uploads` persistence and validation remain covered by `apps/backend/src/api/store/pod/uploads/__tests__/route.spec.ts`.
