# T13 Report: Tester Findings (4 Dec)

## Item status

1. DONE - Kept Claude's edits in `apps/storefront/src/lib/cart-server.ts` (`item.subtotal`) and `apps/backend/src/workflows/hooks/validate-personalisation.ts` (verified `_qty_break`), added a guard rejecting client-supplied `_qty_break` on non-personalised lines too, updated `CheckoutSummary.tsx` to render `item.line_total`, added unit tests in `apps/backend/src/lib/__tests__/quantity-breaks.spec.ts` and `apps/storefront/src/lib/__tests__/cart-and-cookies.test.ts`, and added E2E regression coverage in `apps/storefront/e2e/t13-tester-findings.spec.ts` buying qty 2 personalised mug + qty 3 hoodie and verifying all line totals, subtotal, shipping, tax, and total match across `/cart`, `/checkout`, `/order/[id]`, and the confirmation email in `logs/mail/`.
2. DONE - Added `apps/storefront/e2e/z-t13-matrix.spec.ts` exercising every sellable product template family (`blanket`, `canvas`, `hoodie`, `keychain`, `light`, `mug`, `ornament`, `pillow`, `plaque`, `sign`, `sweatshirt`, `tshirt`, `tumbler`; `poster` currently has 0 published products in the catalog): adds 1 unit, updates to 2 units, completes checkout with `manual-test`, and names the product type and handle on any failure.
3. DONE - Added `apps/backend/src/lib/checkout-errors.ts`, wired error sanitization with logged `reference_id` in `apps/backend/src/api/store/pod/checkout/complete/route.ts`, `apps/storefront/src/app/api/checkout/complete/route.ts`, and `apps/storefront/src/app/checkout/CheckoutClient.tsx`, plus unit tests in `apps/backend/src/lib/__tests__/checkout-errors.spec.ts` and E2E verification in `apps/storefront/e2e/t13-tester-findings.spec.ts`.
4. DONE - Measured sticky preview height into `--pod-pz-sticky-height` and applied `scroll-margin-top` plus `_focusAndRevealField` in `packages/personalizer/src/element.ts` and `packages/personalizer/src/personalizer.css`; verified via bounding-box assertions at 375x812 in `apps/storefront/e2e/t13-tester-findings.spec.ts` and inspected `docs/screens/T13/product-mug-missing-focus-375.png`.
5. DONE - Added programmatic focus (`tabIndex={-1}`) and top-of-viewport scrolling to `#step-2-heading` and `#step-3-heading` on step transitions in `apps/storefront/src/app/checkout/CheckoutClient.tsx` and `apps/storefront/src/app/checkout/page.module.css`; verified at 375x812 in `apps/storefront/e2e/t13-tester-findings.spec.ts` and inspected `docs/screens/T13/checkout-step2-390.png`.
6. DONE - Added atomic `SET ... PX ... NX` helper in `apps/backend/src/lib/redis-client.ts` and 24-hour hashed IP + review Redis dedup in `apps/backend/src/modules/reviews/helpful-dedup.ts` wired into `apps/backend/src/api/store/pod/reviews/[id]/helpful/route.ts`; verified in `apps/backend/src/modules/reviews/__tests__/helpful-dedup.spec.ts` and via 8 cookie-less requests in `apps/storefront/e2e/t13-tester-findings.spec.ts`.
7. DONE - Enforced canonical singular `/shop/<type>` with HTTP 308 permanent redirect (preserving query parameters) for plural `/shop/<slug>` in `apps/storefront/src/app/shop/[type]/page.tsx`, fixed plural links in `apps/storefront/src/app/[productSlug]/page.tsx` and `apps/storefront/src/lib/related-products.ts`, and verified every product type's canonical tag, redirect, menu, sitemap, and breadcrumbs in `apps/storefront/e2e/t13-tester-findings.spec.ts`.
8. DONE - Added `timezone` (`America/Chicago`, `"placeholder": true`) to `data/site.json`, updated the single `formatOrderDate` helper in `packages/personalizer/src/order-confirmation.ts`, wired it across order confirmation, `/track-order`, `/account`, and confirmation emails, and verified in `packages/personalizer/src/order-confirmation.test.ts` and `apps/storefront/e2e/t13-tester-findings.spec.ts`.
9. DONE - Removed `"Placeholder rate table"` from tax labels in `packages/personalizer/src/order-confirmation.ts`, renamed internal HTML/CSS identifiers (`item-placeholder`, `data-placeholder`, `pzStagePlaceholder`), and added a scripted check across 15 rendered storefront pages and confirmation emails in `apps/storefront/e2e/t13-tester-findings.spec.ts`.
10. DONE - Updated `manual-test` to capture on authorisation (`apps/backend/src/modules/payment-manual-test/service.ts`), wired immediate dry-run fulfilment in non-production (`apps/backend/src/subscribers/payment-captured-fulfil.ts`), fixed Medusa BigNumber money parsing in `apps/backend/src/modules/fulfil/state-machine.ts` (`parseMajorToMinorStrict`), enforced the 15-minute minimum age and full order load in `recoverStuckFulfilment` (`apps/backend/src/modules/fulfil/workflow.ts`), documented Stripe and PayPal capture modes in `docs/DEPLOY.md` and `docs/LAUNCH-CHECKLIST.md`, and verified with unit tests (`apps/backend/src/modules/fulfil/__tests__/t13-fulfil-recovery.spec.ts`) and full E2E path (buy -> confirm -> dry-run payload in `logs/fulfil/` -> `/track-order` shows "In production").
11. DONE - Sized the home hero preview cleanly for phones (`w=240` AVIF rendered at crisp Retina 128x128 beside the seasonal shortcuts in `apps/storefront/src/app/page.module.css`, expanding to 420px editorial layout at 990px+) with `fetchpriority="high"`, preload, and cache warming, and consolidated `Rating.tsx` into a single SVG per card. Gate Lighthouse mobile LCP on `/` dropped from ~2435ms to 1398ms (perf 100, CLS 0.0).
12. DONE - Made breadcrumbs single-line with truncated middle crumbs (`apps/storefront/src/ui/Breadcrumbs.tsx`, `Breadcrumbs.module.css`) and removed the extra mobile vertical gap above "Live preview" (`ProductPageServer.module.css`, `packages/personalizer/src/personalizer.css`). Measured on 375x812: breadcrumb height 32px, gap to "Live preview" 14px.
13. DONE - Improved `apps/storefront/src/ui/Listbox.tsx` keyboard typeahead (700ms buffer, `preventDefault`, scroll active option into view, Enter selects and returns focus to trigger) and added full keyboard-only checkout E2E coverage in `apps/storefront/e2e/t13-tester-findings.spec.ts`.
14. DONE - Added `apps/storefront/e2e/t13-crawler.spec.ts` walking every header, desktop mega-menu, mobile drawer, footer, and sitemap URL (124 URLs at 375px and 135 URLs at 1280px) checking HTTP status, console/page errors, horizontal overflow, image decoding, and button accessible names; fixed the defects uncovered during the pass (listed below).

## Measurements and details

- **Skills loaded**: `design-doctrine`, `design-screen`, `design-component`, `od-craft`, `web-design-guidelines`, `ux-writing`, `frontend-design`, `a11y-audit`, `performance`, `design-qa`, `webapp-testing`, `seo-technical`.
- **Header height at 390px**: `121px` (non-sticky).
- **Lighthouse numbers from `scripts/gate.sh`**:
  - `/`: performance `100`, LCP `1398ms`, CLS `0.0`, JS transfer `146.1 KB`
  - `/shop/mug`: performance `100`, LCP `1209ms`, CLS `0.0`, JS transfer `156.8 KB`
  - `/wreath-ornament-pprod_01M8VT8WKGJ222P81NN6BDPA70`: performance `98`, LCP `2425ms`, CLS `0.0081`, JS transfer `177.2 KB`
- **Defects found and fixed during Item 14 / tester pass**:
  1. Non-personalised product pages (`pine-ridge-classic-hoodie`, `pine-ridge-classic-sweatshirt`) clipped the gallery image past the right edge at 375px (`424px` wide inside a `375px` viewport) because `.productPage`, `.wrapper`, and `.gallery` used `display: grid` without `grid-template-columns: minmax(0, 1fr); min-width: 0;`. Fixed in `ProductPageServer.module.css`, `ProductPageClient.module.css`, and `ProductGallery.module.css`; re-measured gallery width at 375px as `341px`.
  2. `CheckoutSummary.tsx` rendered `item.unit_price * item.quantity` instead of the pre-tax `item.line_total`. Updated to use `item.line_total`.
  3. Product page SSR markup leaked `pzStagePlaceholder` in the class name before hydration. Renamed to `pzStageShell` in `ProductPageServer.module.css` and `apps/storefront/src/app/[productSlug]/page.tsx`.
  4. Real Medusa orders failed fulfilment in `parseMajorToMinorStrict` (`apps/backend/src/modules/fulfil/state-machine.ts`) because Medusa `query.graph` returns `BigNumber` objects (`{ numeric, value, raw_ }`) for `unit_price`. Fixed `parseMajorToMinorStrict` to unwrap Medusa `BigNumber` objects strictly while still rejecting empty/invalid objects, and added unit test coverage.
  5. Parallel Playwright execution (`fullyParallel: true` with 6 workers) exceeded the 120 req/min per-IP dev cart rate limit when all 56 E2E specs ran simultaneously. Set `workers: 2` in `apps/storefront/playwright.config.ts` and moved the 13-family matrix test into `z-t13-matrix.spec.ts` with rate-limit retry without weakening any production rate limits.
- **Screenshots saved and visually inspected in `docs/screens/T13/`**:
  `home-390.png`, `home-1280.png`, `product-mug-390.png`, `product-mug-1280.png`, `product-mug-missing-focus-375.png`, `product-hoodie-390.png`, `checkout-step2-390.png`, `checkout-step2-1280.png`, `order-confirmation-390.png`, `order-confirmation-1280.png`, `track-order-390.png`, `track-order-1280.png`.

## Last 30 lines of `bash scripts/gate.sh`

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
INFO  lighthouse /: perf=100 lcp_ms=1398 cls=0.0
INFO  lighthouse /shop/mug: perf=100 lcp_ms=1209 cls=0.0
INFO  lighthouse /wreath-ornament-pprod_01M8VT8WKGJ222P81NN6BDPA70: perf=98 lcp_ms=2425 cls=0.0081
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

## Anything not verified

- Live Stripe and PayPal webhook capture flows were not exercised against external payment gateways (no real payment keys configured in dev); capture mode requirements are documented in `docs/DEPLOY.md` and `docs/LAUNCH-CHECKLIST.md`, and the end-to-end payment-capture -> fulfilment -> tracking flow was verified against `manual-test`.
- The `poster` template family has 0 published products in the development catalog, so Item 2 verified all 13 sellable template families currently published.
- Most demo designs in `pod_design` intentionally have `print_mode: "art-and-text"` with `print_art: null`, so they remain safely held in `needs_attention (print_art_missing)` until print artwork is attached; Item 10 verified the full end-to-end dry-run fulfilment submission and `"In production"` tracking state using `pine-ridge-classic` (which carries verified `print_art`).
