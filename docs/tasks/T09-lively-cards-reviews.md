# T09: livelier product cards, real social proof, review import

Owner feedback after seeing `/shop/mug`: the cards are monotonous (only "Personalised" and "Ships from US"), there are no reviews or feedback, and the reference shops feel more alive. Make the cards and listing feel alive using real data only. The rule in `AGENTS.md` stands: no invented ratings, review counts, "sold" or "viewing" numbers, and no seeded reviews outside test fixtures. Read the design kit `AGENTS.md` first; one accent colour, no emoji, tokens only, no one-sided coloured borders.

## Items

1. Card badge on the image (top-left, at most one, solid background, readable on any photo), chosen by this priority from real data:
   - `Sample design` when the product is demo.
   - `Bestseller` when the product is in the top 10 percent of its product type by paid order lines in the last 30 days and has at least the threshold in `data/site.json` (`badges.bestsellerMinOrders`, default 5).
   - `Popular now` when distinct-session add-to-cart events in the last 7 days reach `badges.popularMinCarts` (default 5).
   - `New` when the product was first published within `badges.newDays` (default 21) days.
   - A seasonal badge from `data/site.json` (`badges.seasonal`: label, occasion tag, start and end date), for example `Holiday pick` on products tagged `christmas`, only inside the dates.
   Badge inputs are computed on the backend and stored in the search document (`badge`, `published_at`, `orders_30d`, `carts_7d`); a scheduled job refreshes them every hour and the reindex computes them. The storefront never computes a badge from client state.
2. Rating row under the title: stars (0.5 steps, drawn with SVG, `aria-label` "4.8 out of 5 from 23 reviews") plus the count, only when the product has at least one approved review. `rating_avg` and `rating_count` live in the search document and are updated when a review is approved or removed. With no reviews the row is absent and the card does not reserve empty space for it in a way that looks broken; rows in the grid still align (use a fixed slot only when at least one card in the row has a rating).
3. Delivery promise line replaces the plain "Ships from US" text: a truck icon and `Arrives by <date>` from the existing delivery estimate for the request country, in the success colour and with `Before Christmas` style wording when the latest arrival is at least one day before the active holiday in `data/site.json`. When no estimate exists, fall back to `Ships from <country>`; never invent a date.
4. Price row: keep price and compare-at; show `Save $5.00` (amount) next to the percent only when compare-at exists. A `Free shipping` chip when the product price alone reaches the free-shipping threshold in `data/shipping.json`.
5. Options hint: small colour dots for the ink or product colours the template offers (max 5, then `+3`), and a short text such as `2 sizes` or `3 lettering styles`. Dots are decorative with a text alternative.
6. Image behaviour: on devices with hover, the second product image fades in on hover (only if a second image exists, lazy loaded, no layout shift) and a `Personalise` button slides in at the bottom of the image; it is a real link to the product page with the personaliser focused. On touch devices neither appears. The wishlist button keeps working and now persists in localStorage with a filled state and an accessible pressed state.
7. Listing page liveliness: a slim strip above the grid with up to three facts that are true for this listing (for example `12 designs`, `Personalised free`, `Order by Dec 10 for Christmas`), built from data; and quick filter chips with small thumbnails for the top occasions in this listing.
8. Real feedback on the home page and product page:
   - Home: a section `What customers say` with up to 6 approved reviews (text, first name and last initial, product thumbnail, date, photo if any). Rendered only when at least 3 approved reviews exist.
   - Product page: the review block from T07 gains customer photos in a scrollable row and a `Verified purchase` or `Verified on <source>` label per review.
9. Review import for genuine reviews the owner already has on another storefront: `tools/reviews/import.mjs` reads `data/reviews/import/*.csv` (columns: design_uid, template, rating, title, body, author_name, date, source, source_url, order_ref, photo). Every row needs `source` and either `source_url` or `order_ref`; rows are imported as `pending` for moderation unless `--approve` is passed; idempotent by (source, order_ref or source_url). Document the columns in `data/reviews/README.md`, including a plain statement that only real customer reviews may be imported. Dry run by default, `--live` writes. Ship the folder empty apart from the README and a header-only example file. Tests use fixtures under the test folder, never `data/`.
10. The product page shows the same badge and, when real, a line such as `In 6 carts right now` (already built in T07); keep thresholds.
11. `/dev/ui` shows the card in every state: no badge, each badge, with rating, without rating, with and without compare-at, long title, one image, two images, no estimate.
12. Tests: unit tests for badge priority and thresholds, rating row rendering rules, delivery line wording, review import validation and idempotency; Playwright at 390px and 1280px for the hover image and Personalise button (desktop only), wishlist persistence, and a listing where a fixture review makes one card show stars (the test creates and approves a review through the API, checks the card, then removes it).

## Acceptance

- `bash scripts/gate.sh` prints `GATE: PASS`, including the Lighthouse budget (do not lower numbers; the product page is close to the LCP limit, so cards must not add client JavaScript beyond a small wishlist island).
- After the run the database holds no reviews that did not come from a test that cleaned up after itself. The report states the number of reviews in the database (expected 0).
- Screenshots of `/shop/mug` and home at 390px and 1280px in `docs/screens/T09/`.

Write `docs/tasks/T09-report.md`, listing which badges actually appear on the current catalogue and why.
