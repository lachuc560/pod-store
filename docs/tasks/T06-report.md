# T06 Report: multi-supplier fulfilment (dry run), Merchize adapter, order operations

## Item Status

1. `DONE` — Created Medusa module `apps/backend/src/modules/fulfil` with `FulfilOrderState`, `FulfilOrderLine`, and `FulfilRequest` models + migration (`Migration20261202195628.ts`), adapter interface (`quote`, `submit`, `status`, `cancel`, `capabilities`), and adapter registry (`apps/backend/src/modules/fulfil/adapters/registry.ts`). Adding a supplier with an existing adapter key requires only a data change in `data/suppliers/`.
2. `DONE` — Built `dry-run` adapter (default fallback for every supplier until its required env keys are set; writes `logs/fulfil/<order>-<supplier>.json`, returns dry reference, advances through `submitted` -> `in_production` -> `shipped` -> `delivered` on a timer), `manual` adapter (writes CSV export + print-file bundle + manifest and parses admin CSV tracking imports), and `merchize` adapter (`apps/backend/src/modules/fulfil/adapters/merchize.ts` + `merchize-map.ts`; requires `MERCHIZE_API_BASE_URL` and `MERCHIZE_API_KEY` from env and refuses to start without them; tested strictly against recorded JSON fixtures).
3. `DONE` — Added declarative routing rules in `data/suppliers/routing.json` and unified routing inside the single canonical function `routeSupplySource` / `selectSupplySourceFromList` (`apps/backend/src/modules/pod/supply-selection.ts`). Routing decisions and reasons are persisted on `FulfilOrderLine`, lines group into one `FulfilRequest` per `(supplier_code, ship_from_country)`, and unroutable lines park the order in `needs_attention`. Unit tests cover each rule and fallback.
4. `DONE` — Built server print file builder (`apps/backend/src/modules/fulfil/print-builder.ts`) rendering print-ready PNGs (transparent when `print_area.transparent !== false`) at template print resolution via `@resvg/resvg-js` with exact `data/fonts/*.ttf` font files and the same layout maths as the browser preview. Private files are served only via HMAC-signed, expiring links (`/fulfil/assets`, `/fulfil/uploads/:id`). Verified with headless Chromium vs server pixel-difference test across three templates (`ornament`, `mug`, `plaque`), all passing under 1.5% MAE and 2.5% differing pixels.
5. `DONE` — Implemented idempotent, retryable fulfilment workflow (`apps/backend/src/modules/fulfil/workflow.ts`) triggered on `payment.captured`, `order.placed`, and verified Stripe/PayPal payment-captured webhooks. One supplier failing does not block requests to another; failures park the order in `needs_attention` with the reason, and retries submit only pending/failed requests.
6. `DONE` — Added scheduled status sync job (`apps/backend/src/jobs/sync-fulfilment-status.ts`, every 5 minutes) polling `status` for open requests, updating tracking and order status, and dispatching idempotent per-shipment emails (`apps/backend/src/modules/fulfil/shipped-email.ts`) that notify the shopper when an order arrives in multiple parcels (`Parcel X of Y`).
7. `DONE` — Built Admin API routes (`/admin/fulfil/orders`, `/admin/fulfil/orders/:id`, `retry`, `reroute`, `cancel`, `requests/:id/export`, `manual/import-tracking`, `suppliers`, `suppliers/import`) and Medusa Admin UI extensions: Fulfilment Queue (`apps/backend/src/admin/routes/fulfilment/page.tsx`) with tabs New / In production / Shipped / Needs attention, supplier filter (button group, no native `<select>`), personalised preview, answers, print download, payload viewer, routing reason, manual review flags, retry, re-route, cancel, and manual tracking CSV import; Order Details widget (`apps/backend/src/admin/widgets/order-fulfilment-widget.tsx`); and Suppliers page (`apps/backend/src/admin/routes/suppliers/page.tsx`) with adapter key status (set / not set / not required, never raw values), source counts, and dry-run diff before applying supplier data import.
8. `DONE` — Added `cancellationWindow` (`60` minutes, `placeholder: true`) to `data/site.json`, customer cancellation endpoint (`POST /store/pod/orders/cancel` + storefront proxy `/api/orders/cancel`), and cancel control with confirmation on `/track-order` (`TrackOrderClient.tsx`). Allowed only inside the window and before any fulfilment request has been submitted.
9. `DONE` — Stored chosen supply-source cost and placeholder flag on `FulfilOrderLine` at purchase time and aggregated revenue, cost, and margin on `FulfilOrderState`, displayed in the admin order view with explicit estimate flagging while source rows are placeholders.
10. `DONE` — Added comprehensive unit and integration tests covering routing rules, adapters (`dry-run`, `manual`, `merchize` fixtures), 3-template pixel diff (`print-pixel-diff.spec.ts`), happy path with 1 supplier, order split across 2 suppliers (`sample-us` + `merchize`) with 2 payload files and 2 print files, partial adapter failure + retry, duplicate webhook deduplication, re-routing, cancellation inside and outside the window (and after submission), and supplier data import dry-run diff + idempotent apply. Executed `src/scripts/seed-fulfil-demo.ts` against the live DB producing `logs/fulfil/6001-sample-us.json`, `logs/fulfil/6001-merchize.json`, `logs/fulfil/print/6001-li_demo_orn_1.png`, and `logs/fulfil/print/6001-li_demo_plq_1.png`.

### T04 Carry-over Items

- `DONE` — Downloaded real OFL `.ttf` and `.woff2` font files into `data/fonts/`, added `validateFontFile` validation in `tools/catalog/lib.mjs` (tested in `tools/catalog/test/validate.test.mjs`), served `/fonts/[...slug]` in storefront, and implemented shared real glyph-width measurement (`packages/personalizer/src/text-fit.ts` via `opentype.js`) used by both the browser preview (`element.ts`, `preview.ts`) and the server print builder (`print-builder.ts`). Text is never silently shrunk below the template minimum size and is flagged for manual review when it overflows or reaches `max`.
- `DONE` — Print file builder reads strictly from the order line's immutable `_snapshot` row (`PersonalisationSnapshot`, which also captures `print_area` at add time in `validate-personalisation.ts`), never from the live `PodTemplate`.
- `DONE` — Uploaded photos are loaded through the private upload store (`PodUpload` + `Modules.FILE`), and supplier payloads carry HMAC-signed, expiring links (`/fulfil/uploads/:id?exp=...&sig=...` and `/fulfil/assets?key=...&exp=...&sig=...`).

## Merchize Documentation Read and UNVERIFIED Fields (`merchize-map.ts`)

Date read: `2026-12-03`

Documentation and public integration guides consulted:
- Merchize Seller Dashboard API Integration portal (`https://seller.merchize.com/login`, Integrations -> API): official OpenAPI/Swagger schema is gated behind an authenticated seller account and was not publicly accessible without credentials.
- Customily Merchize API Integration Guide (`https://www.customily.com/`): documents store-specific `/bo-api` base URL pattern, Bearer Access Token authentication, and order tracking webhooks.
- Order Desk Merchize Integration Guide (`https://www.orderdesk.com/`): documents external order identifiers, shipping address structure, SKU mapping, quantities, and artwork/print file URLs.
- MerchBridge and Customall Merchize Integration Guides: document `/bo-api` base URL configuration and order lifecycle statuses.

Every `UNVERIFIED` field and endpoint in `apps/backend/src/modules/fulfil/adapters/merchize-map.ts` (must be confirmed against the authenticated Swagger/Postman docs in Seller Dashboard -> Integrations -> API before setting live credentials):

1. `MERCHIZE_ENDPOINTS.createOrder` — assumed `POST /order/external/orders`
2. `MERCHIZE_ENDPOINTS.orderStatus` — assumed `GET /order/external/orders/:reference`
3. `MERCHIZE_ENDPOINTS.cancelOrder` — assumed `POST /order/external/orders/:reference/cancel`
4. `order_id` — assumed top-level external order identifier string
5. `identifier` — assumed idempotency / external reference string
6. `shipping_info.full_name` — assumed recipient full name inside `shipping_info` object
7. `shipping_info.address_1 / address_2 / city / state / postcode / country / phone` — assumed address sub-field names inside `shipping_info`
8. `items[].sku` — assumed supplier variant SKU string
9. `items[].price` — assumed major-unit decimal price (confirm major vs minor units and per-item currency requirement)
10. `items[].print_files[].url / position` — assumed array of `{ position, url }` objects for signed print PNG links
11. `items[].attributes` — assumed array of `{ name, value }` personalisation metadata pairs
12. `data.order_id / data.code / data._id` — assumed supplier reference envelope in submit response
13. `data.fulfillment_status / data.status` — assumed lifecycle status string enum values
14. `data.tracking.carrier / data.tracking.number / data.tracking.url` — assumed nested tracking object or `shipments[]` shape in status response

## Gate Output (last 30 lines)

```text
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

## Could Not Verify

- Live Merchize API calls and authenticated Seller Dashboard Swagger/OpenAPI schema: no Merchize API key or seller account exists in this task, and sending requests to live supplier APIs is prohibited. All 14 unconfirmed endpoints/fields are marked `UNVERIFIED` in `merchize-map.ts` and listed above.
- Interactive visual walkthrough inside an authenticated Medusa Admin browser session (`http://localhost:59000/app`): both Medusa Admin routes (`Fulfilment`, `Suppliers`) and the Order Details widget compile cleanly under `medusa build`, and all backend fulfilment APIs and workflows are verified by automated tests; visual inspection of the live admin dashboard requires logging in interactively.
