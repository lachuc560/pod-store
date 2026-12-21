# T12 Report: richer home and listing pages, customer accounts, wishlist, gift guides

## Items

1. DONE: Rebuilt the home page in the exact required order with data-driven visibility rules: trust strip and header, topic tiles, CSS scroll-snap product-type picture strip (only types with published products), seasonal block with server-rendered static end date + live days/hours/minutes client countdown (`SeasonalCountdown`, hidden after `endDate`) and three published product-type shortcuts, `New this week`, two themed gift blocks defined in `data/home.json` (`Gifts for couples` and `Gifts for pet people`, shown only when at least 2 matching published products exist, with lead picture from a published product and 2 products chosen by tags), `Picked for you` from recently viewed (hidden on first visit), `What are you shopping for?` recipient and occasion tiles, `Shop by interest` chips, customer reviews (T09 demo-aware, real/approved only), latest gift guides, and a short brand story block from `data/site.json` (`placeholder: true` kept).
2. DONE: Upgraded listing pages (`/shop/[type]`, `/explore/[topic]`, `/search`) with picture-equipped sub-type chips plus `All types (N)`, intro text clamped to three lines with `See more`/`See less`, a `Shop by occasion` rail built from non-zero facet counts, an active coupon banner from `data/site.json` (`promo`: `WELCOME10`) verified against Medusa's active promotions via `/store/pod/promo/active` with a `Copy code` button, colour/style filters where data exists, backend-supported extra sorts (`Best selling` from 30-day paid order lines, `Top discount` from real `compare_at_price`, `Most viewed` from real demo-aware `view_item` events; sorts without backing data are omitted via `available_sorts`), and keyboard skip links to filters and products.
3. DONE: Implemented customer accounts using Medusa's customer auth (`/auth/customer/emailpass/*`, `/store/customers`, `/store/customers/me`, `/store/customers/me/addresses`, and authenticated `/store/pod/account/orders`): sign up, sign in, sign out, forgotten password and reset password (with `customer-password-reset` subscriber writing HTML emails to `logs/mail` in development), `/account` dashboard with profile editing, address management (using accessible `Listbox`, zero native `<select>`), order history with status/tracking, and one-click `Reorder` for non-personalised lines. Guest checkout remains the default, and `/order/[id]` offers to create an account for the guest's email. Sessions use httpOnly cookies (`pod_customer_token`); rate limits are enforced on `/auth/customer/*` and `/store/pod/account/*`; no social login.
4. DONE: Built `/wishlist` with guest `localStorage` persistence and automatic merge/sync into customer metadata (`metadata.wishlist_ids`) on sign-in and updates; header shows a heart icon with live saved count from 990px (`data-testid="header-wishlist"`).
5. DONE: Added Medusa region/currency display in the header trust strip and footer (`/store/regions`, `/api/region`, `RegionSelector`, `RegionDisplay`). With one configured region (`United States (USD)`), it renders as plain text rather than an interactive control; with multiple regions, it renders an accessible ARIA combobox/listbox that updates cookies, prices, delivery estimates, and `Deliver to`.
6. DONE: Created three original Markdown gift guides in `data/guides/` (184, 186, and 203 words each; marked `DRAFT: needs owner review`; front matter with title, description, date, cover from published products, and related tags; no market-size claims or statistics), `/guides` index, `/guides/[slug]` detail pages with tag-matched related products and `Article` JSON-LD, and added `/sitemaps/guides.xml` to `/sitemap.xml`.
7. DONE: Added `T12Showcase` to `/dev/ui` showing the new home, listing, promo, dynamic sort, and single/multi-region blocks alongside explicit text documenting their hidden conditions.
8. DONE: Added unit tests for home section visibility rules, sort availability, wishlist merge, promo banner visibility, gift guides, backend extra sorts, discount calculation, and password reset email HTML; added Playwright E2E tests (`apps/storefront/e2e/t12-home-listing-accounts.spec.ts`) at 390px and 1280px covering sign up, sign in, sign out, forgot password email in `logs/mail`, guest `manual-test` order + post-order account creation + order history + reorder, wishlist add and merge, clock-mocked seasonal countdown before/after `endDate`, gift guide page with `Article` JSON-LD, promo copy-code button with `WELCOME10`, axe-core checks, and saved all 10 screenshots in `docs/screens/T12/`.

## Skills Loaded

- Before UI work: `design-doctrine`, `design-screen`, `design-component`, `od-craft`, `web-design-guidelines`, `ux-writing`, `frontend-design`
- Before reporting: `a11y-audit`, `design-qa`, `performance`, `webapp-testing`

## Last 30 Lines of `bash scripts/gate.sh` Output

```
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
INFO  lighthouse /: perf=100 lcp_ms=1372 cls=0.0
INFO  lighthouse /shop/mug: perf=100 lcp_ms=1204 cls=0.0
INFO  lighthouse /wreath-ornament-pprod_01M8VT8WKGJ222P81NN6BDPA70: perf=97 lcp_ms=2492 cls=0.0032
PASS  lighthouse budget
PASS  production compose file is valid
PASS  no keys in production example env
PASS  production smoke test log

GATE: PASS
```

## Could Not Verify

- Multi-region switching live against Medusa: the seeded Medusa database currently has only one configured region (`United States` / `USD`), so live pages exercise the single-region plain-text path; the multi-region interactive ARIA combobox/listbox (`RegionSelector`) is verified in `/dev/ui` (`T12Showcase`) and region normalization/resolution is unit-tested, while live multi-currency price recalculation awaits a second Medusa region being configured.
- In full-page Playwright screenshots of Home (`home-1280.png` and `home-390.png`), below-the-fold lazy images on the second and third gift guide cards had not entered the viewport prior to capture; all three guide cover images load and were visually verified in `guides-1280.png` and `guides-390.png`.
