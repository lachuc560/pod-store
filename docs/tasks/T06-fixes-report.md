# T06 fixes report

## Item status

1. DONE: Added `print_art` (per-template map under `data/print/*.png`, validated for transparency and minimum print area pixels) and `print_mode` (`art-and-text` default or `text-only`) to `PodDesign`, catalog importer, catalog validator, and `buildPrintFileFromSnapshot` (composites `print_art` under personalised layers). Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 1 + R39: composites transparent print_art under personalised text layers and computes font file hashes").
2. DONE: Workflow parks `art-and-text` lines missing `print_art` in `needs_attention` with `attention_reason = "print_art_missing"` (zero adapter calls); `pnpm catalog:validate --strict` fails for all 37 published designs missing `print_art` and non-strict warns with the count; added demo transparent PNG `data/print/demo-pine-ridge-art.png` (3600x4200 RGBA) for demo design `pine-ridge-classic` while leaving all 37 Keepsake designs without `print_art`. Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 2") and `tools/catalog/test/validate.test.mjs` ("T06-fixes item 2").
3. DONE: Added unique index on `fulfil_request (order_id, supplier_code, ship_from_country, generation)` and atomic DB compare-and-set claim (`pending -> submitting`, `claim_token`, `claimed_at`) before any adapter call. Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 3: concurrent workflow runs claim via CAS and call adapter exactly once").
4. DONE: Timeout/error after claim transitions request to `submit_unknown` (never back to `pending`); added `findByIdempotencyKey` on `FulfilAdapter`; recovery reconciles `found`, resubmits with the same idempotency key only on definite `not_found`, and parks `unsupported` adapters in `needs_attention`. Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 4").
5. DONE: Added 5-minute recovery job `apps/backend/src/jobs/recover-fulfilment.ts` (`recoverStuckFulfilment`) recovering requests stuck in `submitting` over 10 minutes, `pending`/`scheduled` requests, and paid orders missing a `FulfilOrderState` row across every step boundary. Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 5").
6. DONE: Added `fulfilOn` (`captured` | `authorized`) to `data/site.json` and `verifyOrderPaymentEligible` checks (not cancelled, not refunded, payment captured/authorized per policy) at workflow start and immediately before each adapter call. Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 6").
7. DONE: Missing snapshot, failed print build, failed file store, or failed post-write readback verification (non-zero size, PNG signature, exact width x height) blocks the request with zero adapter calls and never writes a fallback storage key. Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 7").
8. DONE: `manual_review` holds requests in `held_for_review` until admin approves via `approveFulfilmentReview` (`POST /admin/fulfil/orders/:id/approve-review`), recording who approved and when. Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 8").
9. DONE: Added explicit `mode` (`dry-run` | `manual` | `live`) on `PodSupplier` and `data/suppliers/suppliers.json`; missing credentials for `live` fail with `supplier_not_configured` (no silent dry-run fallback); `DryRunFulfilAdapter` refuses real orders in `NODE_ENV=production` unless `ALLOW_DRY_FULFIL=1` and never emits `shipped`/`delivered` states or customer emails in production; `MerchizeFulfilAdapter` refuses `live` while `MERCHIZE_UNVERIFIED_COUNT > 0` unless `MERCHIZE_ALLOW_UNVERIFIED=1`. Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 9") and `routing-and-adapters.spec.ts`.
10. DONE: Added `validateShippingAddressStrict` blocking requests missing shipping name, address line, city, region/province, postal code, or country with no invented defaults. Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 10").
11. DONE: Added `parseStrictMinorUnits` and `parseMajorToMinorStrict` rejecting invalid/negative/non-integer costs and prices (never coercing to zero), and `computeSafeOrderMargin` returning `marginMinor: null` with reason when revenue and cost currencies differ. Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 11").
12. DONE: Shared CAS claim between shopper cancellation (`claimOrderForCancel` -> `cancel_requested`, failing 409 if any request is beyond `pending`/`scheduled`/`held_for_review`) and submission (`claimRequestForSubmission` rejecting `cancel_requested`/`cancelled`); orders inside the `data/site.json` cancellation window queue in `scheduled`. Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 12").
13. DONE: `rerouteOrderToSupplier` creates a new request generation, cancels only moved lines (refusing partial re-route of already-submitted multi-line requests), requires adapter cancel confirmation before creating anything new (aborting unchanged on refusal), never joins already-submitted requests, re-groups replacement lines by `(supplier_code, ship_from_country)`, and rebuilds/re-validates print files against the new supplier print spec. Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 13").
14. DONE: Multi-supplier cancellation records per-request outcomes and moves mixed outcomes to `cancellation_needs_attention` listing which parts were cancelled and which failed. Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 14").
15. DONE: Retry re-checks stored supply source eligibility and re-routes via item 13 when inactive/ineligible; routing sorts with full deterministic tie-break (`priority`, `cost`, `supplier_code`, `source_id`) and stores `supply_source_id`, `routing_rules_version`, `cost_minor`, and `routed_at` on the line. Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 15", including 50-shuffle determinism check).
16. DONE: Missing or invalid `data/suppliers/routing.json` throws in `loadRoutingConfig()` (executed at backend startup via `loaders/validate-routing.ts`) and fails `pnpm catalog:validate`; removed silent fallback to built-in rules. Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 16") and `tools/catalog/test/validate.test.mjs` ("T06-fixes item 16").
17. DONE: Centralized `ALLOWED_REQUEST_TRANSITIONS` and `ALLOWED_ORDER_TRANSITIONS` in `state-machine.ts` rejecting and logging invalid transitions; polling continues on `shipped` requests until `delivered` or 45 days; `deriveOrderStatus` reports `delivered` only when every non-cancelled line is delivered, otherwise `partially_shipped` or `partially_delivered`. Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 17").
18. DONE: `ManualFulfilAdapter.submit()` moves requests to `exported` (not `submitted`); transitions to `in_production` only via `confirmManualRequestUpload` (`POST /admin/fulfil/requests/:id/confirm-upload`) or tracking import. Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 18").
19. DONE: Shipped emails enqueue into `fulfil_email_outbox` (unique on `(request_id, tracking_number)`) and process via `processShippedEmailOutbox` with retries and backoff so failed sends retry and succeeded sends never send twice. Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 19").
20. DONE: Polling counts consecutive failures per supplier (never swallowing errors), sets `supplier_unreachable = true` at 3 consecutive failures, and surfaces the flag on `GET /admin/fulfil/suppliers` and the Admin Suppliers page. Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 20").
21. DONE: Dry-run payload logs and manual CSV/bundles include `request_id` and `g<generation>` so retries and new generations never overwrite prior files. Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 21").
22. DONE: Private asset keys match `^[A-Za-z0-9._-]+$`, resolve with `realpathSync` contained inside the private root, and explicitly refuse symlinks. Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 22": `..`, `../`, `%2e%2e%2f`, `/etc/passwd`, and real symlink).
23. DONE: Supplier signed links default to 7 days from `PUBLIC_ASSET_BASE_URL` (requiring `https://` and non-localhost in `NODE_ENV=production`), support secret rotation via `ASSET_SIGNING_SECRET` + `ASSET_SIGNING_SECRET_PREVIOUS`, provide admin re-issue action (`POST /admin/fulfil/requests/:id/reissue-links`), and preserve `photo_signed_urls` on retried requests. Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 23").
24. DONE: `sanitizePayloadForStorage` drops email and phone, replaces signed asset URLs with bare asset keys in `logs/fulfil` and `payload_json`, and retains street address in dev logs only for fixture orders (`isFixtureOrder: true`). Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 24").
25. DONE: `csvCell` prefixes every CSV cell starting with `=`, `+`, `-`, `@`, tab, or CR with `'`. Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 25").
26. DONE: `buildPrintFileFromSnapshot` enforces max 2 concurrent renders, 30-second timeout, and template pixel cap before rendering. Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 26").
27. DONE: Added `FULFIL_SUBMISSIONS=paused` env switch and database-backed admin pause toggle (`fulfil_setting`, `GET/POST /admin/fulfil/settings/pause`, Admin Fulfilment Queue banner & button) queuing orders in `scheduled` until resumed. Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 27").
28. DONE: Added `fulfil_audit_log` recording every state change, admin action, and adapter call (`who`, `when`, `from`, `to`, `reason`), exposed audit history and plain request labels (`not sent`, `sent to supplier`, `sent (dry run)`, `exported by hand`) in `GET /admin/fulfil/orders/:id` and `FulfilOrderPanel`. Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 28").
- R39 (small part) DONE: Stored SHA-256 font file hashes (`font_hashes`) from `data/fonts/*.ttf` in `PersonalisationSnapshot` (`validate-personalisation.ts`) and exposed `computeTemplateFontHashes`. Covered by `apps/backend/src/modules/fulfil/__tests__/t06-fixes.spec.ts` ("Item 1 + R39").

## Designs with no print artwork (`print_art`)

### Published Keepsake designs without `print_art` (37 designs, intentionally left without invented artwork)

1. `wreath` (`ornament`)
2. `garden` (`mug`)
3. `plaque` (`plaque`)
4. `light` (`light`)
5. `blanket` (`blanket`)
6. `canvas` (`canvas`)
7. `sign` (`sign`)
8. `keychain` (`keychain`)
9. `tumbler` (`tumbler`)
10. `tshirt` (`tshirt`)
11. `pillow` (`pillow`)
12. `cardinal` (`ornament`)
13. `dadmug` (`mug`)
14. `tree` (`canvas`)
15. `bunch` (`mug`)
16. `hearts` (`blanket`)
17. `babylight` (`light`)
18. `babyblanket` (`blanket`)
19. `babyorn` (`ornament`)
20. `petkey` (`keychain`)
21. `couplekey` (`keychain`)
22. `petplaque` (`plaque`)
23. `faithsign` (`sign`)
24. `anniv` (`canvas`)
25. `couplelight` (`light`)
26. `funnymug` (`mug`)
27. `booklight` (`light`)
28. `bookmug` (`mug`)
29. `gardensign` (`sign`)
30. `kitchensign` (`sign`)
31. `cookorn` (`ornament`)
32. `travelcanvas` (`canvas`)
33. `travelkey` (`keychain`)
34. `campsign` (`sign`)
35. `golfmug` (`mug`)
36. `golftumbler` (`tumbler`)
37. `friendplaque` (`plaque`)

### Draft designs without `print_art` (24 designs)

- `data/designs/apparel.json` (12 drafts): `slow-morning-coffee-club`, `ridge-trail-compass`, `quiet-pages-book-society`, `weekend-seed-planter`, `campfire-stories-crew`, `fairway-sunrise-golf`, `sunday-sourdough-baker`, `good-dog-walking-dept`, `passport-stamps-wander`, `stargazer-night-sky`, `kind-classroom-mentor`, `first-coffee-then-kindness`
- `data/designs/decor.json` (12 drafts): `botanical-olive-branch-study`, `bauhaus-warm-arches`, `lunar-phases-vertical`, `kitchen-herb-guide`, `morning-espresso-ratio`, `mountain-contour-lines`, `quiet-reading-corner`, `vintage-compass-rose`, `meadow-wildflower-stem`, `still-waters-psalm-print`, `sunburst-horizon-pillow`, `geometric-pine-stripe`

### Demo design with demo print artwork (1 design)

- `pine-ridge-classic` (`hoodie`, `sweatshirt`, `demo: true`, `status: "ready"`) -> `data/print/demo-pine-ridge-art.png` (3600x4200 RGBA PNG)

## Last 30 lines of gate output

```text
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
PASS  personalizer tests
PASS  T04 screenshots saved
PASS  order email written to logs/mail
PASS  manual-test payment provider present
PASS  no payment keys in source
PASS  fulfilment payloads written
PASS  merchize mapping file present
PASS  print file rendered
PASS  no hardcoded supplier URL in code

GATE: PASS
```

## Could not verify

- Live Merchize supplier API submission, status polling, cancellation, and idempotency lookup against Merchize's live servers were not executed because no Merchize API credentials are configured and live supplier calls are prohibited in this task; all Merchize adapter paths were verified with mocked fetch fixtures and unit tests.
- Real concurrent multi-process Postgres row locking across two separate OS worker processes was verified via unit-level concurrency tests against the CAS contract and single-process live Postgres SQL execution via `seed-fulfil-demo.ts`, rather than spawning two live backend processes simultaneously.
