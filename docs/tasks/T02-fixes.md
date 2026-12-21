# T02 fixes: after cross-review (ChatGPT scored T02 39/100)

Full review: `docs/review/chatgpt-T02.md`. Claude triaged it. Do every item below; items listed under "Not now" are deliberate and must not be done. Keep the search response contract (`hits`, `total`, `facets`) so the storefront keeps working; you may add fields. Do not touch `apps/storefront` except where an item says so.

Each item needs a test that fails before the fix and passes after it.

## Identity

1. Product handle uses the template handle, not the product type: `<design-slug>-<template-handle>`. The validator rejects two products that would share a handle. Existing rows are migrated by the import (no duplicates left behind).
2. Variant SKU is built from the full slug of every option value in the template's declared axis order, never truncated. The validator rejects duplicate SKUs across the whole catalogue before any write. The import matches existing variants by option values, not by SKU.
3. Option axis names and values may not contain `|` or `=`, must be unique, non-empty strings; duplicate axis names are rejected; a template's handle must equal its file name; a template may expand to at most 200 variants.
4. Supply source identity is (supplier, template, variant key, ship-from). Add a database unique constraint on it. One supplier may have several rows for the same variant from different ship-from countries.
5. Store cost as an integer in minor units (`cost_minor`) plus currency. The CSV still takes a decimal with at most 2 places, parsed strictly (no exponent, no hex).

## One rule for "can this be bought"

6. A single function `selectSupplySource({ templateHandle, variantKey, destinationCountry })` in the `pod` module: filter by active source, active supplier and destination, then order by priority, then cost, then supplier code. Everything that needs a source uses it: product route, search document builder, and later cart and fulfilment.
7. Product route: each variant returns `available` (true or false) with its own ship-from and production days for the request's country (region country, default US). A variant with no eligible source is `available: false` with null shipping fields. It never borrows from another variant. The storefront card and API never default ship-from to "US".
8. A product is published only if its design is `ready`, it has art, at least one variant is available for US, and every variant has a price above zero. Otherwise it is a draft. The product route also returns 404 when the linked design is not `ready` or a link is missing, and applies the same rule to siblings.
9. Search documents: products with no valid price or no available variant are not indexed. Colour and ship-from facets come from available variants only. `ship_from` is the list of ship-from countries of the selected sources, not one arbitrary value.
10. Placeholder sources stay usable in development (this is intended), but every API response and search document built from one carries `placeholder: true`, and `pnpm catalog:validate --strict` fails if any sellable variant depends on a placeholder row. T08 will use `--strict`.
11. The validator fails when a variant's price is not above the cost of its selected US source (compare in the same currency; skip with a warning when currencies differ), and when a compare-at price is not above the price.

## Import

12. No fixed `take` limits. Page through existing rows, or fetch by the incoming keys in batches of 200. Product graph reads are batched the same way.
13. Order of writes for a product: create or update as draft, create links, then publish as a last step. Never dismiss a link before its replacement exists.
14. Snapshot semantics: products, designs and supply sources that the import created earlier and that are missing from `data/` are unpublished or deactivated (never deleted). The dry run lists them. The final line gains `deactivated=<n>`; the existing three counters stay.
15. Take a Postgres advisory lock for the duration of a live import; a second import exits with a clear message.
16. `validate.mjs` runs inside `import.mjs` before the first write; a failed validation writes nothing.
17. Counters are also printed per entity type on the lines before the final `IMPORT:` line.
18. Design `overrides` may be keyed by template handle (`overrides.byTemplate.<handle>`), applied on top of the shared overrides.
19. The resolved personaliser config is validated against a strict schema in the validator: known field types only, unique field ids, numbers in range, image paths inside `data/img`.

## Search

20. Index settings are applied once by `search:reindex` and by a start-up check that compares a settings version; never on every sync.
21. `search:reindex` builds a new index, fills it in batches of 1,000, checks the document count, then swaps it with the live index. A failed rebuild leaves the live index untouched.
22. After a live import, only the products whose document inputs changed (product, design tags, template, supply sources) are re-synced. Changing a design's tags or a supplier row must change the search document; add a test for each.
23. A scheduled job every 15 minutes reconciles the index with the database (missing, stale and orphaned documents) and logs counts. Subscriber failures rethrow so the event bus can retry; they are not swallowed.
24. The sync loads supply sources only for the templates involved.
25. Facet counts are disjunctive: the count for each facet ignores that facet's own selected values but respects the others (use multi-search). Several values of one facet are OR, different facets are AND.
26. Set `pagination.maxTotalHits` to 5,000. The route caps `page` so it never goes past the window and returns `has_more` and `total_is_exact`.
27. Route input limits: `q` at most 200 characters, at most 20 values per facet, each at most 60 characters and required to be a known facet value from `data/facets.json` or the category list (unknown values return 400). Malformed input is 400, a search outage is 503 with no `detail` from the upstream error. Price `under-` with no number is 400.
28. Every Meilisearch request has a 5 second timeout (`AbortSignal.timeout`), 30 seconds for indexing calls.
29. No default search key in code. Missing `MEILI_MASTER_KEY` fails fast with a clear message. Remove the hardcoded fallback and any other default secret in source.
30. Product and search routes only return products in a sales channel linked to the request's publishable key.
31. Missing creation date sorts as oldest, not `Date.now()`. Every sort has `id` as a final tie-breaker.

## CSV and validation

32. Replace the hand-written CSV parser with `csv-parse` (sync API): exact header set, no duplicate or unknown columns, exact row width, unterminated quotes rejected, file limit 5 MB and 50,000 rows.
33. Add an `active` column (true or false) to supplier CSVs and document it in `data/suppliers/README.md`.
34. Currencies from an allow-list (USD, GBP, CAD, AUD, EUR, VND); countries must be ISO codes the shop lists in `data/site.json` or the supplier's ship-from list; production days between 0 and 60; priority between 1 and 99; destination list has no empty or duplicate entries; supplier code is lower-case `[a-z0-9-]`; `adapter_key` is one of `dry-run`, `manual`, `merchize`.
35. Image paths are resolved and must stay inside `data/img`, be regular files, and be a readable JPEG, PNG or WebP by signature.
36. A template's product type must belong to its category path; facet values and category slugs are unique ignoring case and whitespace. Blocked terms are checked in title, pitch, tags and sample values.
37. A design marked `ready` with no art image is an error, not a silent draft.

## Not now (decided by Claude, recorded so nobody re-raises them)

- A separate `template_variant` table with immutable ids: the canonical variant key with the character rules in item 3 is enough for this catalogue size.
- Immutable template revisions: orders will snapshot the resolved config at purchase time (T04, T06).
- A durable outbox table: the reconcile job in item 23 covers missed events.
- Search-only and indexing-only Meilisearch keys: done in T08 with the production config.
- Rate limiting: done in T05 for all public routes.

## Acceptance

- `bash scripts/gate.sh` prints `GATE: PASS`.
- `pnpm catalog:import:live` twice still ends with `created=0 updated=0` on the second run.
- Write `docs/tasks/T02-fixes-report.md` with DONE or NOT DONE per numbered item and the test name that covers it.
