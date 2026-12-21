# T02 Report: catalogue data model, import tool, search index

## Items

1. DONE - Created Medusa module `pod` in `apps/backend/src/modules/pod` with models `pod_template`, `pod_supplier`, `pod_supply_source`, and `pod_design`, generated migration `Migration20261202163510.ts`, ran `medusa db:migrate`, registered the module in `apps/backend/medusa-config.ts`, and defined module links `product-template.ts` and `product-design.ts` in `apps/backend/src/links/` (synced link tables `product_product_pod_pod_template` and `product_product_pod_pod_design`).
2. DONE - Created `data/` source files: `data/categories.json` (3 top groups, 14 product types, <= 8 per group), `data/facets.json` (4 facets, <= 12 values each), 14 template files in `data/templates/*.json` (all 11 Keepsake types plus `hoodie`, `sweatshirt`, `poster`, with S to 3XL and 6 colours + size charts on apparel and 3 sizes on canvas/poster, zero supplier data), `data/suppliers/suppliers.json`, `data/suppliers/README.md`, `data/suppliers/sources/sample-us.csv` and `merchize.csv` (133 placeholder rows each covering every template variant), `data/designs/keepsake.json` (37 designs converted via `tools/catalog/convert-keepsake.mjs` + 85 images copied to `data/img/`), `data/designs/apparel.json` and `data/designs/decor.json` (12 draft text/shape designs each with no art image), and `data/blocked-terms.txt` (218 brand, team, league, band, film, game, character, and celebrity terms).
3. DONE - Built `tools/catalog`: `convert-keepsake.mjs`, `lib.mjs`, `validate.mjs` (validating schemas, title length <= 70, allowed facets, blocked terms as whole words, existing templates and images, active supply coverage for every variant, and CSV errors naming file, row, and column), `import.mjs` (dry run by default, `--live` writes via `apps/backend/src/scripts/catalog-import.ts`, idempotent, ending with `IMPORT: created=<n> updated=<n> unchanged=<n>`), and `tools/catalog/test/validate.test.mjs` (12/12 `node --test` tests passing).
4. DONE - Enforced one Medusa product per `(design, template)` pair with handle `<design-slug>-<type>`, and enforced that any design with `status: "draft"` or empty `art_image_paths` imports strictly as a `draft` product (37 published Keepsake products, 28 draft apparel/decor products).
5. DONE - Implemented Meilisearch client (`apps/backend/src/lib/meilisearch.ts`), search document builder (`apps/backend/src/lib/search-index.ts`), event subscriber (`apps/backend/src/subscribers/product-search-sync.ts` on `product.created`, `product.updated`, `product.deleted`), and `pnpm --filter backend run search:reindex` (`REINDEX: indexed=37 skipped=28`) with all required searchable, filterable, and sortable attributes.
6. DONE - Implemented Store API routes `GET /store/pod/search` and `GET /store/pod/products/:handle` (resolving template `personaliser_config` with design `overrides`, highest-priority active supply source shipping info, and published "same design on" siblings) with Vitest tests (6/6 passing in `apps/backend`) and live HTTP verification against the seeded backend.
7. DONE - Added root scripts `pnpm catalog:validate`, `pnpm catalog:import`, and `pnpm catalog:import:live` in `package.json`, updated `pnpm-lock.yaml` for workspace package `@pod-store/catalog-tools`, and ran `bash scripts/gate.sh` to `GATE: PASS`.

## Import Run Counts

- Dry run (`pnpm catalog:import`): `IMPORT: created=555 updated=0 unchanged=0`
- First live run (`pnpm catalog:import:live`): `IMPORT: created=555 updated=0 unchanged=0`
- Second live run (`pnpm catalog:import:live`): `IMPORT: created=0 updated=0 unchanged=555`

## Live Endpoint Verification

- `GET /store/pod/search?q=` -> HTTP 200, `total=37`, `hits=24`, facets populated for `category_path`, `colours`, `interest`, `occasion`, `product_type`, `recipient`, `ship_from` (`{ US: 19, VN: 18 }`), and `style`; zero draft products returned.
- `GET /store/pod/search?type=mug&recipient=dad&sort=price_asc` -> HTTP 200, `total=3` (`dadmug-mug`, `funnymug-mug`, `golfmug-mug`).
- `GET /store/pod/products/wreath-ornament` -> HTTP 200, resolved `personaliser_config.stage.image = "img/ornament-wreath-blank.jpg"`, fields `["name", "line", "font", "ink"]`, `shipping = { ship_from: "US", production_days_min: 2, production_days_max: 4 }`, variant 0 price `12.95` USD, `compare_at_price: 16.95`.
- `GET /store/pod/products/petplaque-plaque` -> HTTP 200, `shipping = { ship_from: "VN", production_days_min: 3, production_days_max: 5 }`, price `29.95` USD, `compare_at_price` omitted.
- `GET /store/pod/products/slow-morning-coffee-club-tshirt` (draft design) -> HTTP 404.

## Gate Output (Last 30 Lines)

```text
PASS  no emoji
PASS  no native select
PASS  no hardcoded hex in storefront CSS
PASS  no blocked terms in data
PASS  pnpm install
PASS  tokens build
PASS  tokens.css written
PASS  tokens contrast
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

GATE: PASS
```

App servers were stopped cleanly with `bash scripts/dev-down.sh` after verification while Docker services remain running.

## Items Not Verified Live

- Live "same design on" siblings with > 0 entries: each of the 37 published Keepsake designs maps to 1 template in `data/designs/keepsake.json`, so live `siblings` returns `[]` for those products (multi-template draft designs exist in `apparel.json` and `decor.json`, and published sibling resolution is verified in `apps/backend/src/api/store/pod/products/[handle]/__tests__/route.spec.ts`).
- Live event-bus subscriber firing on ad-hoc admin create/update/delete mutations was not exercised separately from `search:reindex`; the subscriber loads cleanly into Medusa and uses the same `syncProductsInSearch` / `deleteSearchDocuments` helpers.
