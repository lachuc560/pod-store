# T06: multi-supplier fulfilment (dry run), Merchize adapter, order operations

Depends on T05. The shop uses several print suppliers. Supplier data (SKUs, costs, production times, ship-from) is entered by the owner in `data/suppliers/` (built in T02). No supplier key exists: nothing in this task may send a request that creates, changes or cancels anything at a supplier.

## Items

1. Module `fulfil` in the backend with an adapter interface: `quote(lines)`, `submit(request)`, `status(reference)`, `cancel(reference)`, `capabilities()`. Adapters register by key; a supplier row names its adapter key. Adding a supplier with an existing adapter is a data change only.
2. Adapters:
   - `dry-run` (default for every supplier until its key is set): writes the payload to `logs/fulfil/<order>-<supplier>.json`, returns a reference marked as dry, and advances through states on a timer for testing.
   - `manual`: for suppliers with no API. Produces a CSV or spreadsheet-ready export per supplier and a print-file bundle for the owner to upload by hand, and accepts tracking numbers through an admin import.
   - `merchize`: read Merchize's public API documentation first and build from what it says. Record the documentation URLs and the date read at the top of the adapter file. Base URL and key come from env; the adapter refuses to start without them. Every field mapping lives in one file, `merchize-map.ts`; any field you could not confirm in the documentation is marked `UNVERIFIED` there and listed in the report. If the documentation cannot be reached, build the mapping file as a clearly marked skeleton and say so. Tests run against recorded fixture payloads you write from the documentation, never against the live API.
3. Routing: for each order line, choose a supply source by destination country, active flag, priority and cost, with rules in `data/suppliers/routing.json` (for example prefer ship-from equal to destination; fall back by priority). The decision and its reason are stored on the line. Lines are grouped into one fulfilment request per supplier and ship-from. A line with no eligible source parks the order in `needs_attention`. Unit tests cover each rule and the fallback.
4. Print file builder: for each personalised line, render the print-ready image on the server from the template config and the line's `_data` at the template's print resolution (PNG, transparent where the template says so), with the same layout maths as the browser preview. A test compares server output with the browser preview for three templates and fails above a small pixel difference. Files are private with signed, expiring links.
5. Workflow on payment captured: validate lines, route, build print files, create requests, call adapters, record references and state. Every step is retryable and idempotent; a failure parks the order in `needs_attention` with the reason. One supplier failing does not block requests to another.
6. Status sync: a scheduled job polls `status` for open requests, updates the order, stores tracking per request, and sends a shipped email per shipment (an order split across suppliers tells the shopper it arrives in more than one parcel).
7. Admin extension: a queue with tabs New, In production, Shipped, Needs attention, filterable by supplier; on an order, the personalised preview, answers, print file download, each supplier payload, routing reason, retry, re-route to another supplier, cancel, and a "manual review" flag for lines whose text hit its length limit or whose photo is under the template's minimum resolution. A Suppliers page lists suppliers, their adapter, key status (set or not, never the value), source counts, and runs the supplier data import with a dry-run diff before applying.
8. Cancellation window: the shopper can cancel from the tracking page within the window in `data/site.json` (default 1 hour) if no request has been submitted.
9. Cost and margin: lines store the chosen source's cost at purchase time; the admin order view shows revenue, cost and margin, flagged as estimates while source rows are placeholders.
10. Tests: happy path with one supplier; an order split across two suppliers; adapter failure then retry; duplicate webhook does not create a second request; re-route; cancellation inside and outside the window.

## Acceptance

- `bash scripts/gate.sh` prints `GATE: PASS`.
- A test order with lines routed to two suppliers produces two payload files in `logs/fulfil/` and print files for every personalised line.
- The report lists every `UNVERIFIED` field in `merchize-map.ts` and the documentation pages read.

Write `docs/tasks/T06-report.md`.

## Contract checked by the gate

- At least 2 payload files `logs/fulfil/*.json` and at least 1 rendered print file `logs/fulfil/print/*.png` (development copies; production storage is private).
- A file named `merchize-map.ts` somewhere under `apps/backend/src/modules/fulfil`.
- No Merchize URL in TypeScript code outside comments; the base URL comes from env.

## Carried over from the T04 review

- Text fitting in the print file measures real glyph widths from the template's font files (fonts live in `data/fonts/`, validated like images). The browser preview uses the same measuring function. Text that does not fit is flagged for manual review, never silently shrunk below the template's minimum size.
- The print file is built from the line's `_snapshot` row, never from the current template.
- Uploaded photos reach the print builder through the private upload store; the supplier payload carries signed links that expire.
