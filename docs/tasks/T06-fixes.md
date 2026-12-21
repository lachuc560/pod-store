# T06 fixes: after cross-review (ChatGPT scored T06 39/100)

Full review: `docs/review/chatgpt-T06.md` (finding numbers below as R01 to R46). Claude checked the quoted code against the source and triaged. Do every item; the "Not now" list is deliberate. Still no supplier key: nothing may create, change or cancel anything at a supplier. Each item needs a test that fails before the fix and passes after it.

## Print file is incomplete (found by Claude, most important)

1. The print file today holds only the personalised text; the artwork (for example the wreath) exists only inside the mockup photo. Add print artwork to the data model: a design may carry `print_art` per template handle (path under `data/print/`, PNG with transparency, validated like images, minimum pixel size equal to the template print area). The print builder composites `print_art` under the personalised layers. A design declares `"print_mode": "art-and-text"` or `"text-only"`; default is `art-and-text`.
2. A line whose design is `art-and-text` with no `print_art` file can never be submitted: the workflow parks the order in `needs_attention` with reason `print_art_missing`. `pnpm catalog:validate --strict` fails for every published design in that state; the non-strict run prints a warning with the count. Do not invent artwork: leave the 37 Keepsake designs without `print_art` and list them in the report. Add one clearly named demo artwork for one demo design so the tests have a real case.

## Never submit twice, never lose a submit

3. R01, R14: submission is claimed in the database before any adapter call. One request row moves `pending -> submitting` with a compare-and-set update (`WHERE state = 'pending'`) plus a claim token and claim time; only the worker holding the claim calls the adapter. A unique constraint on (order, supplier, ship_from, generation) stops duplicate rows. Test with two concurrent workflow runs: exactly one adapter call.
4. R02: an adapter call that times out or throws after sending leaves the request in `submit_unknown`, never back in `pending`. Recovery for `submit_unknown` first asks the adapter `findByIdempotencyKey` (new method on the interface); only a definite "not found" allows resubmission, with the same idempotency key. Adapters that cannot look up park the request in `needs_attention`.
5. R14: a recovery job every 5 minutes finds requests stuck in `submitting` for over 10 minutes and orders with captured payment and no fulfilment state, and resumes them through the same claim path. Killing the process between any two steps is covered by a test for each step boundary.
6. R15: the workflow itself checks that the order is paid (captured or authorised per `data/site.json` `fulfilOn`), not cancelled and not refunded, at the start and again immediately before each adapter call.

## Hard gates before a supplier sees an order

7. R03, R12: a missing snapshot, a failed print build, a failed store of the print file, or a file that cannot be read back (size above zero, PNG signature, expected pixel size) blocks that request. No fallback key is ever written.
8. R04: `manual_review` is a hold. A line flagged for review (text at its limit, low-resolution photo, overflow) keeps its request in `held_for_review` until an admin approves it; approval records who and when.
9. R10, R11: adapter choice is explicit. A supplier row carries `mode`: `dry-run`, `manual` or `live`. Missing credentials never silently fall back to dry-run for a `live` supplier (the request fails with `supplier_not_configured`). In production (`NODE_ENV=production`) the dry-run adapter refuses real orders unless `ALLOW_DRY_FULFIL=1`, and its timer never emits shipped or delivered states or emails. The Merchize adapter refuses `live` while `merchize-map.ts` contains any `UNVERIFIED` entry, unless `MERCHIZE_ALLOW_UNVERIFIED=1`; the map exports the count.
10. R38: missing shipping name, address line, city, region, postal code or country blocks the request. No invented defaults.
11. R35, R33: a cost or price that is not a finite non-negative integer in minor units is an error, never zero. Margin is only computed when revenue and cost share a currency; otherwise it is shown as unavailable.

## Cancellation and re-routing

12. R08, R09: shopper cancellation and submission use the same claim: cancelling sets the order to `cancel_requested` with a compare-and-set that fails if any request is beyond `pending`; submission re-checks for `cancel_requested` inside its claim. Submission never starts before the cancellation window in `data/site.json` has passed (the order waits in `scheduled` until then). Test the race both ways.
13. R05, R06, R07, R17, R18, R40: re-routing creates a new request generation. It cancels only the lines being moved; if the old request is already submitted the adapter's `cancel` must confirm before anything new is created, and a refusal leaves everything as it was with the reason shown. Moved lines never join a request that was already submitted. Replacement lines are grouped by supplier and ship-from again. The print file is rebuilt or re-validated against the new supplier's print spec.
14. R16: cancelling an order split across suppliers records the outcome per request; a mixed result is `cancellation_needs_attention` listing which parts were cancelled.
15. R37, R36: a retry re-checks that the stored source is still active and eligible; if not it re-routes through item 13. Routing sorts with a full tie-break (priority, cost, supplier code, source id) and stores source id, routing rules version, cost and decision time on the line. A test shuffles candidates 50 times and gets one winner.
16. R45: a missing or invalid `routing.json` fails start-up and the validator. It never falls back to built-in rules.

## Status, shipments, emails

17. R20, R19, R13: allowed state transitions live in one table; anything else is rejected and logged. Shipped requests keep being polled until delivered or 45 days. The order is `delivered` only when every non-cancelled line is delivered; otherwise `partially_shipped` or `partially_delivered`.
18. R25: a manual export moves the request to `exported`, not `submitted`. It becomes `in_production` only when the admin confirms the upload or imports tracking.
19. R22: shipped emails go through an outbox table (unique on request and tracking number) processed by a job with retries; a failed send is retried and never sent twice.
20. R42: three consecutive polling failures for one supplier raise a `supplier_unreachable` flag shown on the Suppliers page; errors are counted, not swallowed.
21. R41: payload logs and manual bundles are named with the request id and generation; nothing is overwritten.

## Private files and personal data

22. R29: asset keys are matched against `^[A-Za-z0-9._-]+$`, resolved with `realpath`, and must stay inside the private root; symlinks are refused. Tests: `..`, encoded traversal, absolute path, symlink.
23. R26, R27, R28, R30: supplier links are issued for 7 days from a `PUBLIC_ASSET_BASE_URL` that must be https and not localhost when `NODE_ENV=production`. Signing accepts a current and a previous secret (`ASSET_SIGNING_SECRET`, `ASSET_SIGNING_SECRET_PREVIOUS`). An admin action re-issues links for a request. Retried requests carry photo links again.
24. R31: payload logs in `logs/fulfil` and stored payload copies drop email and phone and replace signed links with the asset key. Development logs keep the address only for fixture orders.
25. R32: every CSV cell that starts with `=`, `+`, `-`, `@`, tab or carriage return is prefixed with a single quote; test with a name that is a formula.
26. R43: print rendering runs at most 2 at a time with a 30 second timeout and a pixel cap from the template; over the cap is an error.

## Operator basics

27. Review section 4.2: one switch `FULFIL_SUBMISSIONS=paused` (env, plus an admin toggle stored in the database) stops all adapter submissions; orders queue in `scheduled`.
28. Review section 4.10, R46: every state change, admin action and adapter call writes an audit row (who, when, from, to, reason). The admin order view shows the history and labels each request plainly: not sent, sent to supplier, sent (dry run), exported by hand.

## Not now (decided by Claude)

- R23 several parcels per supplier request, R21 separate financial events, R34 and 4.7 reconciliation of real supplier invoices, 4.9 remake workflow, R44 polling cost at scale: revisit after the first real supplier is connected and its API is known.
- R39 pinning renderer and font versions into the snapshot: fonts are already files in the repo; the snapshot stores the font file hash (do this small part), the rest waits.

## Acceptance

- `bash scripts/gate.sh` prints `GATE: PASS`.
- Write `docs/tasks/T06-fixes-report.md` with DONE or NOT DONE per numbered item and the test that covers it, plus the list of designs with no print artwork.
