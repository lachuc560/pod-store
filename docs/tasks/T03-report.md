# T03 Report: storefront shell, home page, listing pages

## Items

1. DONE - Built shared UI primitives in `apps/storefront/src/ui`: `Button` (and `LinkButton`), `IconButton`, `Chip`, `Listbox` (replacing native `<select>` with ARIA combobox/listbox and full keyboard navigation), `Drawer`, `Skeleton`, `Price`, `Rating` (renders `null` without valid rating and positive review count), `ProductCard` (with separate `WishlistButton` control), `Breadcrumbs`, `Pagination` (with 20, 40, 60 per-page `Listbox`), `EmptyState`, `ErrorState`, and `StoreImage`, all styled via `packages/tokens` CSS variables across required interactive states, plus the `/dev/ui` showcase page displaying all components and states.
2. DONE - Built `SiteHeader` (`apps/storefront/src/components/SiteHeader.tsx`) and `SearchBox` (`apps/storefront/src/components/SearchBox.tsx`): store logo from `NEXT_PUBLIC_STORE_NAME`, large debounced search box calling `/api/search` (proxied to `/store/pod/search`) with keyboard navigation, `localStorage` recent searches, and trending terms from `data/trending.json`, account and cart buttons with cart count badge, desktop category bar with mega menu from `data/categories.json`, phone drawer menu, and a slim top trust strip reading three statements from `data/site.json`.
3. DONE - Built `SiteFooter` (`apps/storefront/src/components/SiteFooter.tsx`) and `NewsletterForm` (`apps/storefront/src/components/NewsletterForm.tsx`) with four link groups and text payment marks from `data/site.json`, plus a newsletter signup form posting through `/api/newsletter` to the new backend route `POST /store/pod/newsletter` (`apps/backend/src/api/store/pod/newsletter/route.ts`, storing subscribers in git-ignored `uploads/newsletter-subscribers.json` with validation, idempotency, success, and error states, and zero changes to backend data models).
4. DONE - Built the server-rendered home page (`apps/storefront/src/app/page.tsx`) fed from backend search, regions, and `data/site.json` / `data/facets.json` in order: horizontally scrollable round topic tiles, one leading seasonal block with a real end date (`2026-12-20T23:59:59Z`, hidden after expiry), 5-column product row "New this week", horizontal-split recipient entry tiles, occasion and interest entry chips with live counts, and a second 5-column product row "Personalised favourites".
5. DONE - Built server-rendered listing pages `/shop/[type]`, `/explore/[topic]`, and `/search` backed by shared `ListingView` and `FilterPanel` components: title and short intro, sub-type chips, dynamic facet filter panel (drawer via `filter-open` on phones, side column from 990px) with counts on every option and instant URL updates with no Apply button, active filter chips with Clear all, sort `Listbox`, result count, product grid, pagination with 20/40/60 per page, and zero-results view showing the query, trending suggestions, and popular products.
6. DONE - Built `ProductCard` with fixed 1:1 aspect ratio image via `StoreImage` (served from `data/img/` via `/img/[...slug]`), two-line title clamp, `Price` with compare-at price and discount percent only when present, `Personalised` label driven by template personaliser fields, ship-from label, single card link to `/<handle>-p<id>`, and a separate sibling wishlist button.
7. DONE - Configured per-page `metadata` / `generateMetadata` across `/`, `/shop/[type]`, `/explore/[topic]`, `/search`, and `/dev/ui` with title, description, canonical URL, and `robots: { index: false, follow: true }` whenever any filter or sort parameter is present.
8. DONE - Added Vitest unit and component tests (`apps/storefront/src/ui/__tests__/ProductCard.test.tsx`, `apps/storefront/src/lib/__tests__/filters.test.ts`, updated `apps/storefront/src/app/__tests__/page.test.tsx`, and `apps/backend/src/api/store/pod/newsletter/__tests__/route.spec.ts`), installed `@playwright/test` + Chromium in `apps/storefront`, added Playwright e2e tests in `apps/storefront/e2e/storefront.spec.ts` (7/7 passing across 390px and 1280px), and saved 6 screenshots in `docs/screens/T03/` (`home-390.png`, `home-1280.png`, `listing-390.png`, `listing-1280.png`, `search-390.png`, `search-1280.png`).

## Verification Summary

- Unit & component tests: `apps/storefront` 11/11 passed (3 files), `apps/backend` 9/9 passed (4 files), `tools/catalog` 12/12 passed, `packages/tokens` 19/19 contrast pairs >= 4.5:1.
- Rendered page gate (`scripts/gates/ui-check.mjs 3`): 15/15 PASS across `/`, `/shop/mug`, `/search?q=mom`, `/search?q=zzzzqqqq`, and `/dev/ui` at 320px, 390px, and 1280px (HTTP 200, zero horizontal overflow, single `h1`, zero native selects, zero emoji or em-dashes, all images sized with alt and loaded, all controls labelled, tap targets >= 24px, zero console errors).
- Playwright e2e (`pnpm --filter storefront run e2e`): 7/7 passed in 2.1s.
- Kit checks: `check_no_emoji.py` PASS, `lint_native_select.py` PASS.
- Background storefront and backend dev servers stopped cleanly via `scripts/dev-down.sh` after the gate run.

## Gate Output (Last 30 Lines)

```text
PASS  typecheck
PASS  tests
PASS  build
PASS  apps/backend has typecheck, test, build scripts
PASS  apps/storefront has typecheck, test, build scripts
PASS  compose config
PASS  dev-up
PASS  backend health (http://localhost:59000/health)
PASS  pod health route (http://localhost:59000/store/pod/health)
PASS  admin app (http://localhost:59000/app)
PASS  storefront home (http://localhost:58000/)
PASS  docker postgres healthy
PASS  docker redis healthy
PASS  docker meilisearch healthy
PASS  catalog validate
PASS  catalog import live
PASS  import is idempotent
PASS  search reindex
PASS  search returns 30+ products with facets
PASS  no drafts in search
PASS  blocked terms list has 150+
PASS  rendered page checks
PASS  kit emoji check
PASS  kit native select lint
PASS  storefront e2e
PASS  T03 screenshots saved

GATE: PASS
```

## Items Not Verified

- Product detail pages (`/<slug>-p<id>`) and live cart mutations belong to T04; product card links carry the required `/<handle>-p<id>` URL shape with `prefetch={false}` so T03 pages produce zero 404 prefetch requests.
- Newsletter persistence uses a local git-ignored JSON store (`uploads/newsletter-subscribers.json`) because backend data models were intentionally not changed in T03.
