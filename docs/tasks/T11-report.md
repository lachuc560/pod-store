# T11 Report: Product Page Depth, Reviews Hub, and Support

## Items

1. DONE — Multi-slide product gallery (`ProductGallery.tsx` + `PersonalisedGalleryZoom.tsx` + `ProductPageClient.tsx` personalised gallery bar) supporting mockups, live preview (kept as slide 1 on personalised products), and optional template `gallery` photos (`data/templates/ornament.json`, `mug.json`, `tshirt.json`, `hoodie.json`; stored via `pod_template.gallery` migration `Migration20261203120000.ts`, validated in `tools/catalog/validate.mjs`, imported idempotently); includes `1 / N` counter, desktop thumbnails, scroll-snap swipe on phones, keyboard arrows, and zoom dialog.
2. DONE — Delivery block (`DeliveryEstimateStatic.tsx` + lazy `DeliveryEstimateCard.tsx`) displays `Deliver to <country>` from the active region, shipping method and arrival window, and a three-step timeline (`Production`, `Shipping`, `Estimated delivery`) from `apps/backend/src/lib/delivery-estimate.ts`; the reliability sentence renders only when `data/site.json` `delivery.onTimeShare` carries a measured value (currently `null`, verified absent).
3. DONE — Returns link (`30-day reprint or refund`) under the price opens an Escape/outside-click dismissible popover with the summary from `data/site.json` (`returnsPolicy`, `placeholder: true`) and a link to `/returns`, paired with a matching eligibility line inside the delivery block.
4. DONE — `Size guide` dialog (`SizeChartDialog.tsx`) with `Inches` and `Centimetres` toggle from template size charts, plus `Photo guidelines` dialog (`PhotoGuidelinesDialog.tsx`) on photo-upload templates showing minimum pixel dimensions and simple inline SVG good/avoid diagrams (no stock faces).
5. DONE — Buy button shows the real compare-at saving (`Add to cart, save $X.XX`) only when a compare-at price exists and plain `Add to cart` when absent; `WishlistButton` sharing the T09 wishlist store sits beside the CTA and inside `StickyBuyBar.tsx`.
6. DONE — Server-rendered `Features` table (`ProductFeaturesAndShare.tsx`) with linked Category path levels, live-updating SKU for the selected variant, Themes linking to `/explore/<topic>`, Material, Ships from, and related tag chips below.
7. DONE — Plain-link Share bar (`Email`, `Facebook`, `Pinterest`, `X`) plus `ShareCopyButton.tsx` with clipboard + fallback confirmation and zero third-party scripts; Open Graph and Twitter Card metadata with product image in `apps/storefront/src/app/[productSlug]/page.tsx`.
8. DONE — Product reviews section (`ProductReviewsStatic.tsx` + `ProductReviewsLoader.tsx` + `ProductReviewsSection.tsx` + `WriteReviewDialog.tsx`) with `This item` and `Shop reviews` tabs, `Bought this item?` empty-state invite, verified order-number + email eligibility check (`POST /store/pod/reviews/check-eligibility`), buyer-only refusal message without a matching delivered order, review form submitting to moderation, and zero structured data emitted from demo rows.
9. DONE — Shop-wide reviews hub at `/reviews` (`apps/storefront/src/app/reviews/page.tsx`, `ReviewsHubClient.tsx`, `GET /store/pod/reviews`, `POST /store/pod/reviews/[id]/helpful`) with star breakdown bars, rating by product type, topic mentions from `data/review-topics.json`, keyword search, custom ARIA sort listbox (`Newest first`, `Highest rated`, `Lowest rated`), rating/product-type/with-photos filters, server-side unique `Helpful` votes per hashed browser session, pagination, `< 3` reviews honest empty state, and `Organization` JSON-LD `AggregateRating` strictly gated on real non-demo reviews.
10. DONE — Related products ranking (`apps/storefront/src/lib/related-products.ts`: shared design tags first, then same product type, excluding current product and demo-flagged items) and `Recently viewed` (`RecentlyViewedSection.tsx` + `RecentlyViewedGrid.tsx`) backed by `localStorage` IDs resolved via `GET /store/pod/search?ids=...` and hidden when empty.
11. DONE — Support ticket system (`apps/backend/src/modules/support/`, migration `Migration20261203121000.ts`, rate-limited `POST /store/pod/support/tickets`, confirmation email written to `logs/mail/`, admin routes `GET/PATCH/DELETE /admin/support/tickets`) and storefront `/support` page (`SupportPageClient.tsx` with ARIA topic listbox, optional order number, email, message, optional photo upload); linked from product page, cart, checkout, and order tracking via `Need help?`, and pre-populated with topic + product via `Report this design`.
12. DONE — Unit tests (`tools/catalog/test/validate.test.mjs`, `apps/backend/src/lib/__tests__/quantity-breaks.spec.ts`, `apps/backend/src/modules/reviews/__tests__/eligibility-and-helpful.spec.ts`, `apps/backend/src/modules/support/__tests__/support-ticket.spec.ts`, `apps/storefront/src/lib/__tests__/related-products.test.ts`, `apps/storefront/src/components/product/__tests__/t11-components.test.tsx`) and Playwright E2E + axe-core (`apps/storefront/e2e/t11-product-reviews-support.spec.ts`) at 390px and 1280px covering gallery swipe/zoom, size guide toggle, share copy, quantity-break tamper check, write-review refusal and fixture delivered-order submission + cleanup, `/reviews` hub and empty state, `/support` ticket submission + admin status update + cleanup, and recently viewed.
13. DONE — `Buying more?` quantity breaks table driven by `data/pricing.json` (`placeholder: true`), margin-validated against supplier cost in `tools/catalog/validate.mjs`, server-priced via `apps/backend/src/lib/quantity-breaks.ts` (grouping by `product_id` across identical personalised lines and apparel group-order rows, ignoring client-tampered prices, reverting when quantity drops), active row highlighted in UI, reflected in cart and checkout, and covered by server-authority E2E tamper test.
14. DONE — Express checkout buttons (Stripe Payment Request wallet button and PayPal) rendered strictly when matching provider keys are configured in env and supported by the browser (absent when unconfigured, verified in DOM and unit tests); `More payment options` disclosure lists only backend-enabled methods with no unconfigured provider logos.
15. DONE — Pay-later message (`Pay in 4 interest-free payments of $X`) rendered strictly when enabled on a configured provider and the unit price falls within `data/site.json` `payLater` bounds (absent when unconfigured, unit-tested when enabled).
16. DONE — Guarantee block near the buy button with accent-coloured inline SVG seal, title, and copy from `data/site.json` (`guarantee`, `placeholder: true`), linking to `/returns`.
17. DONE — Delivery block lists every shipping option offered for the region (`Standard Shipping` $5.95 and `Premium Shipping` $12.95, seeded via `seed-checkout.ts` and `data/shipping.json`), updating the three-step timeline and shipping price live when toggled and persisting the chosen method into checkout.
18. DONE — Buy-column `Policies` and `Need support?` rows with inline icons linking to `/returns`, `/support` (`Submit a ticket`), and `/support?topic=report-design&product=...` (`Report this design`).
19. DONE — Product-page reviews pagination with `Previous`, `1 / N` counter, `Next`, `Write your review` positioned beside the pager, and keyboard focus moved to the first review card on page change.
20. DONE — `You might love these` upgraded to up to 12 ranked products in a two-row 6-per-view CSS scroll-snap carousel with prev/next buttons on desktop and a two-column grid on phones (`RelatedCarousel.tsx` + `RelatedCarouselShell.tsx`).
21. DONE — `Explore related searches` (`ExploreRelatedSearches.tsx`) rendering up to 12 image-and-label tiles linking to topic and product-type pages with at least 3 published products, using native `<details>` for `Show more`.
22. DONE — Bottom breadcrumb row with `Report this design` link aligned at the right, rendered directly above `Recently viewed`.

## Skills Loaded

- `design-doctrine` (`/Users/loveminsu/.agents/skills/design-doctrine/SKILL.md`)
- `design-screen` (`/Users/loveminsu/.agents/skills/design-screen/SKILL.md`)
- `od-craft` (`/Users/loveminsu/.agents/skills/od-craft/SKILL.md`)
- `web-design-guidelines` (`/Users/loveminsu/.agents/skills/web-design-guidelines/SKILL.md`)
- `ux-writing` (`/Users/loveminsu/.agents/skills/ux-writing/SKILL.md`)
- `frontend-design` (`/Users/loveminsu/.gemini/config/skills/frontend-design/SKILL.md`)
- `a11y-audit` (`/Users/loveminsu/.agents/skills/a11y-audit/SKILL.md`)
- `design-qa` (`/Users/loveminsu/.agents/skills/design-qa/SKILL.md`)

## Database Verification Counts

Measured directly against local Postgres (`podstore-postgres-1`) after `scripts/gate.sh` completed:

- Non-demo `pod_review` rows (`is_demo = false AND deleted_at IS NULL`): **0**
- Demo `pod_review` rows (`is_demo = true AND deleted_at IS NULL`, intact from T09b): **373**
- Non-demo `pod_review_helpful_vote` rows (`deleted_at IS NULL`): **0** (all **775** rows belong to `is_demo = true` demo reviews)
- `support_ticket` rows (`deleted_at IS NULL`): **0**

## Measured Lighthouse, Accessibility, and Screenshots

Source: `logs/lighthouse/summary.json` from the passing `scripts/gate.sh` run:

| Page | Performance (min 85) | LCP ms (max 2500) | CLS (max 0.1) | Client JS gzip KB (product max 180) |
|---|---:|---:|---:|---:|
| `/` | 100 | 1383 | 0.0 | 148.7 |
| `/shop/mug` | 98 | 2443 | 0.0 | 159.2 |
| `/wreath-ornament-pprod_01M8VT8WKGJ222P81NN6BDPA70` | 97 | 2498 | 0.0036 | 179.1 |

- `@axe-core/playwright` audit in `apps/storefront/e2e/t11-product-reviews-support.spec.ts` and `t07-seo-a11y.spec.ts`: **0 serious and 0 critical violations** across product (apparel and personalised), `/reviews`, `/support`, home, listing, cart, and checkout.
- Screenshots saved and visually inspected in `docs/screens/T11/`:
  - `docs/screens/T11/product-apparel-1280.png`
  - `docs/screens/T11/product-apparel-390.png`
  - `docs/screens/T11/product-personalised-1280.png`
  - `docs/screens/T11/product-personalised-390.png`
  - `docs/screens/T11/reviews-1280.png`
  - `docs/screens/T11/reviews-390.png`
  - `docs/screens/T11/support-1280.png`
  - `docs/screens/T11/support-390.png`

## Last 30 Lines of `scripts/gate.sh` Output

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
INFO  lighthouse /: perf=100 lcp_ms=1383 cls=0.0
INFO  lighthouse /shop/mug: perf=98 lcp_ms=2443 cls=0.0
INFO  lighthouse /wreath-ornament-pprod_01M8VT8WKGJ222P81NN6BDPA70: perf=97 lcp_ms=2498 cls=0.0036
PASS  lighthouse budget
PASS  production compose file is valid
PASS  no keys in production example env
PASS  production smoke test log

GATE: PASS
```

## What Could Not Be Verified

- Live Stripe Payment Request / PayPal express checkout transactions and live pay-later provider widgets were not executed against external payment APIs because no live Stripe or PayPal credentials are configured in this environment; absence when unconfigured was verified in Playwright E2E and enabled-state rendering/bounds math was verified in unit tests.
- Automated gates, axe-core, and Lighthouse prove objective tokens, contrast, accessibility, mobile-first structure, and speed budgets; they do not prove subjective visual taste.
