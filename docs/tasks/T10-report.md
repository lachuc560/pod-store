# T10 Report: Header, Mega Menu and Visual Polish

1. DONE: Upgraded the top trust strip (`apps/storefront/src/components/SiteHeader.tsx`, `SiteHeader.module.css`, `TrustIcon.tsx`, `data/site.json`) to a full-width brand-accent band (`--color-action-primary` with `--color-text-on-action`, contrast verified 4.99:1) displaying three statements with lucide-geometry inline icons and bold lead phrases (`trust[].lead`, `trust[].detail`, preserving `placeholder` flags). On phones it renders one statement at a time rotating every 5 seconds, paused on hover, focus, and `prefers-reduced-motion`, while keeping all three statements in the DOM for screen readers.
2. DONE: Updated the main header row with logo, a larger accent-outlined search box (`--size-touch` height, `2px solid var(--color-action-primary)` border, filled primary icon button), and three icon-over-label actions (`Track order` -> `/track-order`, `Account`, `Cart` with badge count). Labels stay visible from `990px`; phones show icon-only triggers with accessible names.
3. DONE: Added cycling search placeholder in `apps/storefront/src/components/SearchBox.tsx` sourced from `data/trending.json` (static first value on SSR for zero layout shift, stops on focus, input, or `prefers-reduced-motion`), added a `Trending:` chips row below the search box (`data/trending.json` `chips[]`, horizontally scrollable on phones), and added read-only `tools/trending/suggest.mjs` printing top real non-demo non-bot search terms from `pod_storefront_event` without ever writing `data/trending.json`.
4. DONE: Upgraded the desktop category bar with larger type (`--text-base`), full-outline open/selected state (no one-sided border), click and 150 ms hover-intent opening, Escape / outside-click / blur closing (restoring focus on Escape), ArrowLeft/ArrowRight/Home/End navigation across top items, and a single `<nav>` landmark with headings for the open panel. Added right-side `Reviews` link with star icon (shown only when `approvedReviewCount >= 3`) and outlined pill button `Create your own` linking to the new `/create` page (`apps/storefront/src/app/create/page.tsx`) listing every personalisable product type with its real starting price.
5. DONE: Extended `data/categories.json` with per-group `menu` configuration and built `apps/storefront/src/lib/mega-menu.ts` (`buildMegaMenuData`) plus lazy-loaded `apps/storefront/src/components/MegaMenuPanel.tsx` and cached `/api/menu` route so menu code and data load on interaction. Displays columns 1-2 `Product types` (`All <group>` first, zero-count types hidden), column 3 secondary facet list (`By recipient` / `By occasion`, zero-count facets hidden), column 4 `Featured` (up to 2 published non-demo picture tiles unless `DEMO_CATALOG=1`), a dim overlay starting directly below the category bar, and no panel for empty groups.
6. DONE: Built lazy-loaded phone drawer `apps/storefront/src/components/MobileMenuDrawer.tsx` driven by the same menu data as accordions, with a two-up featured tiles row at the top of each expanded group and `Track order` + `Create your own` pinned in the drawer footer.
7. DONE: Built `buildLiveTopicTiles` (`apps/storefront/src/lib/mega-menu.ts`) and wired it into `apps/storefront/src/app/page.tsx` so home topic tiles render only for topics with at least one published product and use a real product image (never an empty grey circle). Added an empty-topic warning check in `tools/catalog/validate.mjs` with a unit test in `tools/catalog/test/validate.test.mjs`.
8. DONE: Raised visual energy within the token system: brand accent on trust strip, search outline, primary buttons, active states, and price savings; stronger display section headings (`--text-3xl` on desktop) with supporting lines on the home page; alternating plain (`--color-surface-page`) and softly tinted (`--color-surface-sunken`) home bands; subtle hover lift on product cards (`ProductCard.module.css`) respecting `prefers-reduced-motion`. All token and rendered contrast gates remain green.
9. DONE: Added a compact 3-item trust row with icons above the footer link groups in `apps/storefront/src/components/SiteFooter.tsx` and `SiteFooter.module.css`, kept `Track order` linked in the footer, and kept the T09b `Demo data` pill intact.
10. DONE: Added a Header & Navigation States showcase section (`apps/storefront/src/app/dev/ui/HeaderShowcase.tsx` + `UiShowcaseClient.tsx`) on `/dev/ui` displaying trending chips, search focused with suggestions, open mega menu state, and phone drawer preview.
11. DONE: Added unit tests in `apps/storefront/src/lib/__tests__/mega-menu.test.ts` (mega menu builder hiding empty types/facets/groups, never selecting demo products unless `DEMO_CATALOG=1`, capping at 2 featured tiles, live topic tiles, `/create` builder, and `tools/trending/suggest.mjs` aggregation) and `tools/catalog/test/validate.test.mjs` (empty topic warning), plus Playwright E2E and axe tests at 390px and 1280px in `apps/storefront/e2e/t10-header-menu-polish.spec.ts`. Saved and visually verified all 6 screenshots in `docs/screens/T10/`.

## Skills Loaded

Loaded from `~/.agents/skills/<name>/SKILL.md` per `AGENTS.md`:
- `design-doctrine`
- `design-screen`
- `od-craft`
- `ux-writing`
- `web-design-guidelines`
- `frontend-design`
- `a11y-audit`
- `performance`
- `design-qa`
- `webapp-testing`

## Screenshots Saved (`docs/screens/T10/`)

- `docs/screens/T10/home-closed-1280.png`
- `docs/screens/T10/home-mega-open-1280.png`
- `docs/screens/T10/home-390.png`
- `docs/screens/T10/home-drawer-open-390.png`
- `docs/screens/T10/create-390.png`
- `docs/screens/T10/create-1280.png`

## Last 30 Lines of `bash scripts/gate.sh`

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
INFO  lighthouse /: perf=100 lcp_ms=1375 cls=0.0
INFO  lighthouse /shop/mug: perf=98 lcp_ms=2427 cls=0.0
INFO  lighthouse /wreath-ornament-pprod_01M8VT8WKGJ222P81NN6BDPA70: perf=98 lcp_ms=2372 cls=0.0
PASS  lighthouse budget
PASS  production compose file is valid
PASS  no keys in production example env
PASS  production smoke test log

GATE: PASS
```

## What Could Not Be Verified

- Automated gates, axe, and Lighthouse prove objective tokens, contrast, accessibility, mobile-first layout, and speed budgets (`/` 100 / 1375ms, `/shop/mug` 98 / 2427ms, product 98 / 2372ms, CLS 0.0, product JS 179.3 KB <= 180 KB); they do not prove subjective visual taste.
- `Reviews` header link currently links to `/#home-reviews-heading` because the standalone `/reviews` page lands in T11.
- `tools/trending/suggest.mjs` ran cleanly against local Postgres and returned 0 real search terms because no non-demo search events have been submitted yet; its ranking and filtering logic was verified via unit tests.
