# T12: richer home and listing pages, customer accounts, wishlist, gift guides

Read `docs/research/printblur-gap.md` (rows marked T12). Same rules as T11: real data only, our own wording and look, design kit, Lighthouse budget kept (home is server rendered; carousels use CSS scroll-snap, not a JavaScript slider library).

## Items

1. Home page, in this order, each section fed by data and hidden when it has too little: trust strip and header (T10); topic tiles; a row of product-type picture tiles that scrolls (only types with published products); the seasonal block with a live countdown (days, hours, minutes; server renders the static end date, the client island ticks; hidden after the date) and three type shortcuts; `New this week`; two themed gift blocks defined in `data/home.json` (title, lead picture from a published product, link, two products chosen by tags), for example gifts for couples and gifts for pet people, shown only when at least two matching products exist; `Picked for you` from recently viewed (hidden for a first visit); `What are you shopping for?` recipient and occasion tiles; `Shop by interest` chips; customer reviews (T09, real only); latest gift guides; a short brand story block from `data/site.json` (placeholder flag kept).
2. Listing pages: sub-type chips with a small picture and `All types (N)`; intro text clamped to three lines with `See more`; a `Shop by occasion` rail built from facet counts in this listing (zero-count values hidden); a coupon banner from `data/site.json` (`promo`: code, text, start, end) with a copy button, shown only when the code exists as an active Medusa promotion; extra filters where data exists (colour with counts, style) and extra sorts (`Best selling` from paid order lines in 30 days, `Top discount` from real compare-at, `Most viewed` from real events; a sort with no data behind it is not offered); skip links to filters and to products.
3. Customer accounts with Medusa's customer auth: sign up, sign in, sign out, forgotten password (email written to `logs/mail` in development), account page with profile, addresses, order history with status and tracking, and reorder for non-personalised lines. Guest checkout stays the default; after a guest order the confirmation page offers to create an account for that email. Sessions use httpOnly cookies; rate limits on auth routes; no social login.
4. Wishlist page `/wishlist`: works from localStorage for guests and syncs to the account when signed in (merge on sign-in); header shows a heart with a count from 990px.
5. Country and currency selector in the header strip and footer: lists the regions configured in Medusa (today only the United States in USD). With one region it renders as plain text, not a control. Changing it updates prices, delivery estimates and `Deliver to`.
6. Gift guides: Markdown posts in `data/guides/` (front matter: title, description, date, cover picture from a published product, related tags), index at `/guides` and post pages with related products from the tags, `Article` structured data, in the sitemap. Write three short original guides (150 to 250 words each) about choosing personalised gifts, marked `DRAFT: needs owner review` like the static pages. No market-size claims or statistics.
7. `/dev/ui` gains the new home and listing blocks in their states (hidden conditions listed in text).
8. Tests: unit tests for home section visibility rules, sort availability, wishlist merge, promo banner visibility; Playwright at 390px and 1280px for sign up, sign in, order history after a `manual-test` order, wishlist add and merge, countdown present before the date and absent after (clock mocked), a guide page, the copy-code button with a fixture promotion.

## Acceptance

- `bash scripts/gate.sh` prints `GATE: PASS` including Lighthouse and axe.
- Screenshots of home, `/shop/mug`, account, `/wishlist`, `/guides` at 390px and 1280px in `docs/screens/T12/`.

Write `docs/tasks/T12-report.md`.


## Demo data note

Demo data from T09b (`is_demo` rows, `DEMO_DATA=1`) stays in the development database. Everything you build that shows ratings, reviews, counters or "best selling" must read through the same demo-aware queries, show well with that data, and never emit structured data from demo rows. "No reviews or tickets in the database" in the acceptance means no non-demo ones.
