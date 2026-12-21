# T02: catalogue data model, import tool, search index

Depends on T01. Goal: real, curated products in the database and a search index the storefront can filter.

## Items

1. Medusa module `pod` in `apps/backend/src/modules/pod` with four models and their migrations:
   - `template`: handle (unique), version, product_type, category path, print area, personaliser config (JSON, the shape documented at the top of `~/Documents/13_Dev-Projects/keepsake-pod-theme/assets/pod-personalizer.js`), option axes (for example size, colour), size chart (JSON, optional).
   - `supplier`: code (unique), name, adapter key, active flag, ship-from countries.
   - `supply_source`: template handle, variant option values, supplier code, supplier SKU, base cost, currency, production days min and max, ship-from country, destination countries, priority, active flag. A variant may have several sources from different suppliers. The storefront's ship-from and production days come from the highest-priority active source.
   - `design`: uid (unique), title, pitch, tags by facet (`recipient`, `occasion`, `interest`, `style`), art image paths, sample personalisation values, overrides (JSON), status (`draft`, `ready`).
   Link template and design to the Medusa product with module links, not by copying fields into product metadata.
2. `data/` source files, all hand-readable:
   - `data/categories.json`: three top groups (Personalised gifts, Apparel, Home decor) and at most 8 product types under each.
   - `data/facets.json`: the allowed values for recipient, occasion, interest, style. At most 12 values per facet.
   - `data/templates/*.json`: one file per template. Start with the product types used by the 37 Keepsake designs, then add t-shirt, hoodie, sweatshirt (sizes S to 3XL, 6 colours each, with a size chart), poster and canvas (3 sizes each). Templates carry no supplier data.
   - `data/suppliers/suppliers.json` and `data/suppliers/sources/<supplier>.csv` (columns: template, option values, supplier_sku, cost, currency, production_min, production_max, ship_from, destinations, priority). The owner fills these in by hand or from a supplier export, so document the columns in `data/suppliers/README.md` and make validation errors name the file, row and column. Seed two sample suppliers (`merchize` and `sample-us`) whose rows are placeholders marked in a `placeholder` column.
   - `data/designs/keepsake.json`: converted from `~/Documents/13_Dev-Projects/keepsake-pod-theme/dev/designs.json` by a script `tools/catalog/convert-keepsake.mjs`; copy the referenced images into `data/img/`.
   - `data/designs/apparel.json` and `data/designs/decor.json`: 12 original designs each. Text-only or simple shapes you describe in words; mark each `"status": "draft"` with no art image, so they import as unpublished drafts.
   - `data/blocked-terms.txt`: at least 150 brand, team, league, band, film, game, character and celebrity names, one per line.
3. `tools/catalog`: `validate.mjs` (schema, title length 70, facet values allowed, blocked terms as whole words, every design names an existing template, images exist, every sellable variant has at least one active supply source, every source row names a known supplier and template variant), `import.mjs` (creates or updates categories, products, variants, prices in USD, links; dry run by default, `--live` writes; idempotent; prints created / updated / unchanged counts), and `node --test` tests for the validator covering each rejection.
4. Product rule: one product per design and template pair. Handle is `<design-slug>-<type>`. A design with status `draft`, or with no art image, imports as a draft product and never as published.
5. Meilisearch: a backend subscriber indexes published products on create, update and delete, and a command `pnpm --filter backend run search:reindex` rebuilds the index. Indexed fields: title, pitch, product type, category path, the four facets, colours, price min, ship-from, created date. Filterable: type, category, the four facets, colour, price, ship-from. Sortable: price, created date.
6. Store API routes: `GET /store/pod/search?q=&type=&recipient=&occasion=&interest=&style=&price=&sort=&page=` returning hits, total and facet counts; `GET /store/pod/products/:handle` returning the product with its template (personaliser config resolved with overrides) and "same design on" siblings. Tests for both with the seeded data.
7. Root scripts: `pnpm catalog:validate`, `pnpm catalog:import` (dry), `pnpm catalog:import:live`.

## Acceptance

- `pnpm catalog:validate` exits 0; adding a blocked term to a design title makes it exit non-zero (covered by a test).
- `pnpm catalog:import:live` twice: the second run reports 0 created and 0 updated.
- The search route returns the Keepsake products with non-zero facet counts; a draft design does not appear.
- `bash scripts/gate.sh` prints `GATE: PASS`.

Write `docs/tasks/T02-report.md` as described in `AGENTS.md`, including the counts printed by both import runs.

## Output contract checked by the gate

- `pnpm catalog:import:live` ends with one line exactly in this form: `IMPORT: created=<n> updated=<n> unchanged=<n>` (totals across every entity type).
- `GET /store/pod/search` responds with JSON `{ hits: [...], total: <n>, facets: { <facet>: { <value>: <count> } } }`. At least 30 published products after the import.
- The gate runs with the app servers up; the import and reindex commands must work while the backend is running.
