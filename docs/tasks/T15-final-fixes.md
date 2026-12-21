# T15: last fix round before the owner's inputs (ChatGPT: code 81/100, experience 78/100)

Full text: `docs/review/chatgpt-T14.md` (N16 to N22 and section 5). Claude triaged; do every item. No new features. Each item needs a test that fails before and passes after. Report: `docs/tasks/T15-report.md`. Screenshots at 390 and 1280 into `docs/screens/T15/` taken with the cookie choice already stored (so the notice is absent), plus one pair with a fresh session to show the notice.

## Code

1. N17: order creation is the point of no return. After `completeCartWorkflow` succeeds, nothing can turn the response into an error: upload binding, order loading and every later step run in their own guarded block, are idempotent, and are recorded in a `post_order_task` row (order id, task, status, attempts) that a job retries. The response always carries the order id and the confirmation page can rebuild itself from the order alone. A retry of "Place order" for a cart that already produced an order returns that same order (no second order, no error). Tests: force each post-order step to fail once; the shopper lands on the confirmation page, the task is retried by the job and ends `done`; a repeated completion returns the same order id.
2. N16: shopper routes under `/store/pod/*` are reachable only through the storefront. In `infra/Caddyfile` the public host no longer proxies `/store/*` to the backend (webhooks for payment providers keep their own explicit paths, and admin stays on the admin host). The backend also refuses `/store/pod/*` requests that lack a valid `X-BFF-Auth` in production, with 403. `prod-local.sh` smoke: a direct call to a `/store/pod` route through Caddy is refused, the same call through the storefront `/api` works, and rate limits follow the real client address.
3. N18: the eligibility endpoint writes one neutral row to the existing outbox (`review_invite_request`: order number, email, requested at) before it answers; the worker decides eligibility and sends or drops. No `setImmediate`, no silent catch. Test: kill the worker between answer and send; after restart the email is sent once.
4. N19: the storefront upload route applies a per-address limit and a small global concurrency ceiling before reading the body, and streams the body to the backend instead of building `FormData` in memory. Test: 30 parallel uploads get 429 beyond the ceiling and memory stays flat (report the measured peak).
5. N13, N14: show in the report the reconciliation job file and a table of every storefront `/api` route with the schema it validates against; a test walks the route files and fails when a mutating route has no schema.
6. For the next reviewer, list in the report the file paths and test names that cover: password reset expiry and replay (08), address ownership (23), the unique-index migrations (11, 14, N06), the print builder's upload owner check (07), the atomic attach helper (N01).

## Experience (phone first; desktop must not get worse)

7. N20: with a stored choice the cookie notice never renders. With no choice it is at most 72px tall on phones, sits below the content flow on product, checkout, confirmation and tracking pages (it never covers the buy bar, the "Place order" button or the status timeline), and the choice persists across routes and reloads (test both choices).
8. N21: example text in personalisation fields is a placeholder only, never a value, and the preview carries a small "Example" tag until the shopper types; then the tag becomes "Your design" and the progress line counts completed fields ("2 of 4 details added"). A completed field shows a check mark.
9. Section 5 item 2: on phones the preview stays visible while typing (sticky, at most 34 percent of the viewport height while a field is focused) and the sticky bar shows the configured total and "Add to cart" (or "Personalise" while details are missing).
10. Section 5 item 4: product page order below the buy button on every width: one delivery line, quantity price breaks, guarantee, then description. SKU, taxonomy and the feature table move into a closed "Product details" accordion near the bottom.
11. Section 5 item 3: the phone home page is at least 30 percent shorter (measure page height at 390px before and after and report both): keep hero, category strip, bestsellers, shop by recipient, shop by occasion, reviews, one guide row; interest tags and the second product-type grid go behind "Browse all" links.
12. N22: a delivery option on phones is two rows: method and price on the first, the full arrival range on the second on one line; premium shipping has a one-line benefit taken from `data/site.json`.
13. Lighthouse through the gate after these changes: home LCP 2000ms or less, product page 2400ms or less. Report the numbers.

## Waiting for the owner (do not attempt)

- Brand name and identity (section 5 item 1), real customer photos (item 5), a real payment provider transaction with webhook replay and refund, a real supplier order. List these four at the top of `docs/DEPLOY.md` launch checklist as "needs the owner".
