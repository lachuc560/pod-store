# T02 Fixes Report

1. DONE — Product handle uses `<design-slug>-<template-handle>`, validator rejects collisions, and import migrates existing rows without duplicates (`tools/catalog/test/validate.test.mjs`: `T02-1: builds product handle from template handle and rejects colliding handles`; `apps/backend/src/scripts/__tests__/catalog-import.spec.ts`: `T02-1, 2, 13: migrates existing variant by option values (not SKU) and creates replacement link before dismissing old link`).
2. DONE — Variant SKU built from full untruncated option value slugs in template axis order; validator rejects duplicate SKUs globally; import matches variants by canonical option values (`tools/catalog/test/validate.test.mjs`: `T02-2: builds full untruncated variant SKUs in declared axis order and rejects duplicate SKUs`; `apps/backend/src/scripts/__tests__/catalog-import.spec.ts`: `T02-1, 2, 13: migrates existing variant by option values (not SKU) and creates replacement link before dismissing old link`).
3. DONE — Option axes reject `|`/`=`, empty/duplicate names and values; template handle must match filename; max 200 expanded variants (`tools/catalog/test/validate.test.mjs`: `T02-3: rejects pipe/equals/duplicate axes, handle!=filename, and >200 variants`).
4. DONE — Supply source identity is `(supplier_code, template_handle, variant_key, ship_from_country)` with DB unique index `IDX_pod_supply_source_identity_unique` (`Migration20261202172433.ts`) and multi-ship-from support (`tools/catalog/test/validate.test.mjs`: `T02-4: allows same supplier/variant from different ship_from countries and rejects duplicate 4-tuple`).
5. DONE — Supply cost stored as integer minor units (`cost_minor`) plus currency, migrated from `base_cost`, with strict decimal parsing (`tools/catalog/test/validate.test.mjs`: `T02-5: parses decimal cost strictly to integer minor units and rejects exponent/hex/>2 decimals`; `apps/backend/src/scripts/__tests__/catalog-import.spec.ts`).
6. DONE — Single canonical `selectSupplySource` / `selectSupplySourceFromList` in `apps/backend/src/modules/pod/supply-selection.ts` and `PodModuleService` used by product route, search builder, and import (`apps/backend/src/modules/pod/__tests__/supply-selection.spec.ts`: `selectSupplySourceFromList filters by active source, active supplier, and destination, then orders by priority, cost_minor, supplier_code`).
7. DONE — Product route computes per-variant `available`, `ship_from`, `production_days_min`, `production_days_max` for requested country (default `US`); unavailable variants return `available: false` with null shipping fields and never borrow from other variants or default to `"US"` (`apps/backend/src/api/store/pod/products/[handle]/__tests__/route.spec.ts`: `T02-7: marks unavailable variant as available:false with null shipping and never borrows from another variant`).
8. DONE — Products publish only when design is `ready`, has art, at least one variant is available for US, and every variant has price > 0; product route returns 404 when design is not ready or a link is missing, and applies the same rule to siblings (`apps/backend/src/api/store/pod/products/[handle]/__tests__/route.spec.ts`: `T02-8: returns 404 when linked design is not ready or pod_template link is missing`; `apps/backend/src/scripts/__tests__/catalog-import.spec.ts`).
9. DONE — Search documents exclude products with invalid prices or no available US variants; `colours` and `ship_from` (as a list) come from available variants only (`apps/backend/src/api/store/pod/search/__tests__/route.spec.ts`: `T02-9 & T02-31: excludes invalid price / unavailable products, builds colours & ship_from list from available variants only, and defaults missing created_at to 0`).
10. DONE — Placeholder sources propagate `placeholder: true` on search documents and API responses; `pnpm catalog:validate --strict` fails if any sellable variant depends on a placeholder row (`tools/catalog/test/validate.test.mjs`: `T02-10: fails --strict when sellable variants depend on placeholder sources`; `apps/backend/src/api/store/pod/products/[handle]/__tests__/route.spec.ts`; `apps/backend/src/api/store/pod/search/__tests__/route.spec.ts`).
11. DONE — Validator rejects price <= selected US source cost (same currency; warns when currencies differ) and rejects `compare_at_price <= price` (`tools/catalog/test/validate.test.mjs`: `T02-11: fails when price <= US source cost, warns on differing currency, and fails when compare_at_price <= price`).
12. DONE — Replaced all fixed `take` limits with paginated `listAllPaged` / `graphAllPaged` / `graphByIdsBatched` helpers in batches of 200 (`apps/backend/src/scripts/__tests__/catalog-import.spec.ts`: `T02-1, 2, 4, 5, 8, 12, 13, 14, 17, 22`).
13. DONE — Import writes products as `draft` first, creates replacement links before dismissing old links, and publishes only as the final step (`apps/backend/src/scripts/__tests__/catalog-import.spec.ts`: `T02-1, 2, 4, 5, 8, 12, 13, 14, 17, 22` and `T02-1, 2, 13`).
14. DONE — Snapshot semantics deactivate/unpublish missing supply sources, designs, and products without deleting; dry run lists them; final summary line includes `deactivated=<n>` (`apps/backend/src/scripts/__tests__/catalog-import.spec.ts`: `T02-1, 2, 4, 5, 8, 12, 13, 14, 17, 22`).
15. DONE — Live import acquires a Postgres session advisory lock on a single dedicated connection and exits with a clear error on contention (`apps/backend/src/scripts/__tests__/catalog-import.spec.ts`: `T02-15: acquires Postgres advisory lock on single connection and rejects concurrent live import`).
16. DONE — `validate.mjs` runs inside `import.mjs` before any write and exits non-zero without writing on failure (`tools/catalog/test/validate.test.mjs`: `T02-16: import.mjs runs validateCatalog before any write and fails on invalid data`).
17. DONE — Per-entity counters (`categories`, `templates`, `suppliers`, `supply_sources`, `designs`, `products`, `links`) are printed before the final `IMPORT:` line (`apps/backend/src/scripts/__tests__/catalog-import.spec.ts`: `T02-1, 2, 4, 5, 8, 12, 13, 14, 17, 22`).
18. DONE — Design `overrides.byTemplate.<handle>` is applied on top of shared overrides in both validator and product route (`tools/catalog/test/validate.test.mjs`: `T02-18: applies overrides.byTemplate.<handle> on top of shared overrides`; `apps/backend/src/api/store/pod/products/[handle]/__tests__/route.spec.ts`: `T02-18: resolves design overrides.byTemplate.<handle> on top of shared overrides`).
19. DONE — Resolved personaliser config validated against strict schema: known field types (`text`, `photo`, `choice`, `list`, `count`), unique field ids, numeric ranges, and image paths inside `data/img` (`tools/catalog/test/validate.test.mjs`: `T02-19: rejects invalid resolved personaliser config (unknown field type, duplicate ids, out-of-range numbers, escaping image path)`).
20. DONE — Index settings applied once by `search:reindex` and cached version/settings check (`ensureSearchIndexSettingsOnce`), never PATCHed on every sync (`apps/backend/src/lib/__tests__/meilisearch-and-sync.spec.ts`: `T02-20: applies settings only when settings differ and skips PATCH on subsequent syncs`).
21. DONE — `search:reindex` builds a temp index in batches of 1,000, checks document count, swaps atomically, and cleans up leaving live index untouched on failure (`apps/backend/src/lib/__tests__/meilisearch-and-sync.spec.ts`: `T02-21: rebuildAndSwapSearchIndex fills temp index in batches of 1000, checks count, swaps, and leaves live index untouched on failure`).
22. DONE — Live import incrementally re-syncs only products whose inputs changed; changing design tags or supplier rows updates the search document (`apps/backend/src/lib/__tests__/meilisearch-and-sync.spec.ts`: `T02-22: changing design tags or supplier row changes the built search document`; `apps/backend/src/scripts/__tests__/catalog-import.spec.ts`).
23. DONE — Scheduled job `apps/backend/src/jobs/reconcile-search-index.ts` runs every 15 minutes (`*/15 * * * *`) reconciling missing, stale, and orphaned docs; subscriber rethrows failures for event-bus retries (`apps/backend/src/lib/__tests__/meilisearch-and-sync.spec.ts`: `T02-23: reconcileSearchIndex repairs missing, stale, and orphaned docs, and subscriber rethrows errors`).
24. DONE — `syncProductsInSearch` loads supply sources only for the templates involved (`apps/backend/src/lib/__tests__/meilisearch-and-sync.spec.ts`: `T02-24: syncProductsInSearch loads supply sources ONLY for the templates involved`).
25. DONE — Disjunctive facet counts implemented with Meilisearch `/multi-search` (`OR` within each facet, `AND` across facets) (`apps/backend/src/api/store/pod/search/__tests__/route.spec.ts`: `T02-25 & T02-30 & T02-31`).
26. DONE — `pagination.maxTotalHits` set to 5,000; search route caps `page` within the window and returns `has_more` and `total_is_exact` (`apps/backend/src/api/store/pod/search/__tests__/route.spec.ts`: `T02-26: caps page within maxTotalHits (5000) window and computes has_more and total_is_exact`).
27. DONE — Search route enforces `q <= 200`, `<= 20` facet values, `<= 60` chars per value, known facet allow-lists, strict price parsing (rejecting `under-` with 400), and returns 503 with no upstream `detail` on outage (`apps/backend/src/api/store/pod/search/__tests__/route.spec.ts`: `T02-27: rejects malformed inputs with 400 (q>200, >20 values, >60 chars, unknown facet, under-) and returns 503 with no detail on outage`).
28. DONE — Every Meilisearch request sets `AbortSignal.timeout` (5s read, 30s indexing) (`apps/backend/src/lib/__tests__/meilisearch-and-sync.spec.ts`: `T02-28: attaches AbortSignal timeout to read and indexing Meilisearch requests`).
29. DONE — Removed hardcoded `MEILI_MASTER_KEY`, `JWT_SECRET`, and `COOKIE_SECRET` fallbacks so missing secrets fail fast (`apps/backend/src/lib/__tests__/meilisearch-and-sync.spec.ts`: `T02-29: fails fast with clear error when MEILI_MASTER_KEY is missing`).
30. DONE — Product and search routes scope results to the publishable API key's linked sales channels (`apps/backend/src/api/store/pod/products/[handle]/__tests__/route.spec.ts`: `T02-30: returns 404 when product is outside the publishable key sales channels`; `apps/backend/src/api/store/pod/search/__tests__/route.spec.ts`: `T02-25 & T02-30 & T02-31` and `T02-30: returns empty results immediately when publishable key has zero linked sales channels`).
31. DONE — Missing `created_at` sorts as oldest (`0`), and every sort appends `id:asc` as the final tie-breaker (`apps/backend/src/api/store/pod/search/__tests__/route.spec.ts`: `T02-9 & T02-31` and `T02-25 & T02-30 & T02-31`).
32. DONE — Replaced hand-written CSV parser with `csv-parse` sync API enforcing exact headers, no duplicates/unknown columns, exact row width, strict quotes, 5 MB file limit, and 50,000 row limit (`tools/catalog/test/validate.test.mjs`: `T02-32: rejects unknown/duplicate CSV columns, wrong row width, and unterminated quotes via csv-parse`).
33. DONE — Added `active` (`true`/`false`) column to supplier CSVs and documented it in `data/suppliers/README.md` (`tools/catalog/test/validate.test.mjs`: `T02-33: requires active column (true or false) in supplier CSVs`).
34. DONE — Validated currency allow-list, ISO countries against `data/site.json`/supplier ship-from list, production days `0..60`, priority `1..99`, non-empty/unique destinations, supplier code `[a-z0-9-]`, and `adapter_key` allow-list (`tools/catalog/test/validate.test.mjs`: `T02-34: enforces currency allow-list, country list, production 0..60, priority 1..99, destinations, code, and adapter_key`).
35. DONE — Image paths resolved strictly inside `data/img`, checked as regular files (including symlink realpath check), and verified by JPEG/PNG/WebP magic bytes (`tools/catalog/test/validate.test.mjs`: `T02-35: rejects path traversal outside data/img and invalid image file signatures`).
36. DONE — Template `product_type` checked against `category_path`, facet values and category slugs unique ignoring case/whitespace, and blocked terms checked in title, pitch, tags, and `sample_values` (`tools/catalog/test/validate.test.mjs`: `T02-36: rejects product_type mismatching category_path, duplicate facets/category slugs, and blocked terms in tags/sample_values`).
37. DONE — Ready design with empty `art_image_paths` fails validation as an error (`tools/catalog/test/validate.test.mjs`: `T02-37: rejects a ready design with no art image`).

## Last 30 lines of gate output

```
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

## Notes / Anything not verified

- All 37 items were implemented, covered by automated tests (28 catalog tests, 25 backend tests, 13 storefront tests, and Playwright E2E), and verified through `bash scripts/gate.sh` printing `GATE: PASS`.
- The second live import (`logs/gate-import2.log`) emitted per-entity counters followed by `IMPORT: created=0 updated=0 unchanged=555 deactivated=0`.
- Cron execution of `reconcile-search-index` at the 15-minute wall-clock boundary was not waited out in real time; its reconciliation logic (`reconcileSearchIndex`) was verified directly in unit tests (`meilisearch-and-sync.spec.ts`), and Medusa loaded the job cleanly during startup and build.
