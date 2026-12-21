# T11: product page depth, reviews hub, support

Read `docs/research/printblur-gap.md` (rows marked T11). The owner compared our product page with the reference and found ours thin. Build the missing pieces with real data only (`AGENTS.md` rules stand: no invented ratings, counts, discounts). Structure is learned from the reference; wording, colours, images and measurements are our own. Design kit rules apply; keep the Lighthouse budget (product page LCP is close to the limit, so everything below the buy column loads lazily and adds no blocking JavaScript).

## Items

1. Gallery: all product pictures (mockup, live preview, detail, size or scale picture when present) with a counter (`1 / 5`), thumbnails on desktop, swipe with scroll-snap on phones, keyboard arrows, and a zoom dialog. The live preview stays the first slide for personalised products. Templates gain optional `gallery` pictures (for example a size-in-hand picture) in `data/templates/`; missing ones are simply absent.
2. Delivery block replaces the single line: `Deliver to <country>` (from the region, changeable through the country selector when T12 lands; until then read-only), the method and arrival window, then a three-step timeline: Production (start date), Shipping (dispatch date), Estimated delivery (window), all from the existing estimate function. One honest sentence about reliability appears only when `data/site.json` carries a measured value (`delivery.onTimeShare`, placeholder flag respected); otherwise the sentence is absent.
3. Returns: a `Free returns` or `30-day reprint or refund` link under the price that opens a popover with the policy summary from `data/site.json` and a link to `/returns`; a matching eligibility line inside the delivery block.
4. Guides: `Size guide` dialog from the template size chart (inches and centimetres toggle); `Photo guidelines` dialog on templates with a photo field (minimum pixels, good and poor examples drawn as simple diagrams, no stock faces).
5. Buy button shows the real saving when a compare-at price exists (for example `Add to cart, save $4.00`); nothing when it does not. A wishlist button sits beside it and in the sticky bar, sharing the T09 wishlist store.
6. Features table: Category path (each level a link), SKU of the selected variant, Themes (links to `/explore/<topic>` for the design's tags), Material, Ships from. Related tags as chips under it.
7. Share: mail, Facebook, Pinterest, X and copy link, as plain links and one copy button with a confirmation; no third-party scripts. Open Graph and Twitter card meta with the product picture.
8. Reviews section with two tabs: `This item` and `Shop reviews` (count shown only when above zero). With no review for the item: a short invitation `Bought this item?` and a `Write a review` button that asks for order number and email, checks them against a delivered order line of this product, then opens the review form (rating, title, text, photos). Without a matching order it explains that reviews are from buyers only. Submitted reviews go to moderation.
9. Shop-wide reviews page `/reviews`: rating summary with star breakdown bars, rating by product type, topic mentions with counts (from `data/review-topics.json`), search, sort (newest, highest, lowest), filters (rating, product type, with photos), `Helpful` votes (one per browser, stored server side with a hashed session), pagination. With fewer than 3 approved reviews the page explains that reviews appear after first deliveries and shows how reviews are collected; it never shows a number it does not have. `Product` and `Organization` structured data include ratings only when real.
10. `You may also like`: 8 products ranked by shared design tags, then same product type, excluding the current one and demo items; and `Recently viewed` (localStorage ids resolved through the search route, hidden when empty).
11. Support: `/support` with a ticket form (topic listbox, order number optional, email, message, optional picture) stored in a `support_ticket` table with an admin list (New, Open, Closed, reply note, status change) and a confirmation email written to `logs/mail` in development; rate limited. A `Need help?` line on the product page, cart, checkout and tracking pages links to it. `Report this design` on the product page opens the same form with the topic preset and the product attached.
12. Tests: unit tests for the related-products ranking, review eligibility check, helpful-vote uniqueness, ticket validation; Playwright at 390px and 1280px for gallery swipe and zoom, size guide, share copy, write-review refusal without an order and success with a fixture delivered order (cleaned up afterwards), `/reviews` empty state, ticket submission, recently viewed.

## Acceptance

- `bash scripts/gate.sh` prints `GATE: PASS` including Lighthouse and axe.
- The database holds no reviews or tickets except those created and removed by tests; the report states the counts.
- Screenshots of the product page (personalised and apparel), `/reviews` and `/support` at 390px and 1280px in `docs/screens/T11/`.

Write `docs/tasks/T11-report.md`.

## Additions from the owner's Printerval screenshots (same task, same rules)

13. Quantity price breaks: a `Buying more?` table under the quantity control (for example `2+ items $X each`, `3+`, `4+`) driven by `data/pricing.json` (`quantityBreaks` per product type: minimum quantity and percent off, `placeholder` flag) and implemented as Medusa price rules or a promotion the server applies, never as client arithmetic. The validator fails when any break would put the unit price at or below the selected supplier cost. The active row highlights as the quantity changes, the cart and checkout show the same unit price, and a test tampers with the quantity and price to prove the server decides. For personalised products the break applies per identical line and across group-order lines of the same product.
14. Express payment buttons under Add to cart (wallet button through Stripe's payment request, and PayPal) that render only when the matching provider is configured with keys and the browser supports it; with no keys the area is absent, not greyed out. A `More payment options` disclosure lists the enabled methods from the backend. No provider logo is shown for a method that is not enabled.
15. Pay-later message (`Pay in 4 interest-free payments of $X`) only when a pay-later method is enabled on the configured provider and the amount is inside that method's range from `data/site.json`; otherwise absent. The amount is the server price divided as the provider documents.
16. Guarantee block near the buy button: a small seal drawn as inline SVG in the accent colour, title and one line from `data/site.json` (`guarantee`, placeholder flag kept), linking to `/returns`.
17. Delivery block lists every shipping option the region offers (for example Premium and Standard) each with its own arrival window and price; the timeline follows the option the shopper picks, and that choice carries into checkout.
18. Policies and support rows with icons in the buy column: `Policies` (refund or reprint window from `data/site.json`) and `Need support?` with `Submit a ticket` and `Report this design` links (item 11).
19. Reviews in the product page paginate with previous and next and a `1 / N` counter, keep `Write your review` beside the pager, and move focus to the first review of the new page.
20. `You might love these` becomes a two-row carousel of 12 products on desktop (CSS scroll-snap with previous and next buttons, 6 per view) and a two-column grid on phones.
21. `Explore related searches`: up to 12 tiles (small picture from a published product plus label) linking to topic and product-type pages that share tags with this product, with `Show more`; only destinations with at least 3 published products.
22. A second breadcrumb row at the bottom of the page with the report link at the right, above `Recently viewed`.


## Demo data note

Demo data from T09b (`is_demo` rows, `DEMO_DATA=1`) stays in the development database. Everything you build that shows ratings, reviews, counters or "best selling" must read through the same demo-aware queries, show well with that data, and never emit structured data from demo rows. "No reviews or tickets in the database" in the acceptance means no non-demo ones.
