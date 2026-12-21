# T03: storefront shell, home page, listing pages

Depends on T02. Read the design kit's `AGENTS.md` and `PLAN.md` section 6 first. All data comes from the backend routes built in T02; no hardcoded product lists.

## Items

1. Shared UI in `apps/storefront/src/ui`: Button, IconButton, Chip, Listbox (replaces select), Drawer, Skeleton, Price, Rating (renders nothing without data), ProductCard, Breadcrumbs, Pagination, EmptyState, ErrorState. Each has every state required by `AGENTS.md`. A page `/dev/ui` shows all of them in all states for review.
2. Header: logo text (store name from env), a large search box with suggestions (debounced call to the search route, keyboard navigation, recent searches in localStorage, trending terms from `data/trending.json`), account and cart buttons with a cart count, a category bar from `data/categories.json` that opens a mega menu on desktop and a drawer on phones. A slim top strip with three trust statements read from `data/site.json`.
3. Footer: four link groups from `data/site.json`, a newsletter form that posts to a backend route storing the email (with validation, success and error states), payment marks as text labels.
4. Home page sections in this order, each fed by data: topic tiles (round images, horizontally scrollable), one large seasonal block with a real end date from `data/site.json` (hidden after that date), a 5-column product row "New this week", entry tiles by recipient, entry chips by occasion and interest, a second product row "Personalised favourites". One section leads; do not make every section the same card grid.
5. Listing pages `/shop/[type]`, `/explore/[topic]` and `/search`: title and short intro, sub-type chips, a filter panel (drawer on phones, side column from 990px) built from the facet counts the API returns, with a count on every option and an "Apply" free experience (filters apply immediately and update the URL), active filter chips with clear-all, sort listbox, result count, product grid, pagination with 20, 40 or 60 per page. Zero results shows the query, suggestions and popular products.
6. ProductCard: image with fixed aspect ratio, title clamped to two lines, price, compare-at price and percent only when present, "Personalised" label when the template has fields, ship-from label. Whole card is one link; wishlist button is a separate control.
7. Metadata: title and description per page, canonical URL, `noindex` when any filter or sort parameter is present.
8. Tests: component tests for ProductCard variants and the filter URL logic; Playwright tests in `apps/storefront/e2e` for search suggestions, applying and clearing filters, and the phone drawer menu, at 390px and 1280px.

## Acceptance

- `bash scripts/gate.sh` prints `GATE: PASS` (it now runs the kit's contrast, states, responsive, mobile-first, native-select and emoji checks on the rendered pages, plus the Playwright suite).
- No horizontal scroll at 320px on home, listing and search.
- Screenshots of home, a listing and search at 390px and 1280px saved to `docs/screens/T03/`.

Write `docs/tasks/T03-report.md`.

## Contract checked by the gate (scripts/gates/ui-check.mjs, which you may read but not edit)

- `@playwright/test` is a dev dependency of `apps/storefront`, with Chromium installed (`pnpm --filter storefront exec playwright install chromium`), and a script `e2e` that runs the suite headless against the running dev servers.
- Test ids: `site-header`, `site-search` (the search input wrapper), `site-footer`, `product-card` (each card, containing its link), `filter-open` (phone button) or `filter-panel`, `sort`, `empty-state`.
- Pages `/`, `/shop/mug`, `/search?q=mom`, `/search?q=zzzzqqqq` and `/dev/ui` are checked at 320, 390 and 1280px for: HTTP 200, no horizontal overflow, exactly one `h1`, no native select, no emoji or em-dash in text, every image with width, height, alt and loading correctly, every link, button and input with an accessible name, tap targets at least 24px, no console errors.
- Product images come from `data/img/`; serve them through the backend or the storefront so cards show real images, never broken ones.
