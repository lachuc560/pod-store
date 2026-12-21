# T12 fixes, part 1: security and correctness (ChatGPT: code 49/100)

Full review: `docs/review/chatgpt-T12.md` (finding numbers 01 to 30). Claude checked the quoted code and triaged. Do every item; "Not now" is deliberate. No new features. Each item needs a test that fails before and passes after. Report file: `docs/tasks/T12-fixes-report.md`.

## Who owns what

1. Finding 01, 27: `apps/backend/src/api/store/pod/account/orders/route.ts` authorises by `customer_id` only. Remove the email match entirely. Query orders filtered by `customer_id` in the database (sorted, paged), not a scan of every order. Check that an order placed while signed in carries that customer's id; fix checkout if it does not. A guest order is reached through `/track-order` (order number plus email) as before. Test: customer B registered with the email of a guest order sees zero orders; customer A sees only their own.
2. Finding 23: integration tests prove a signed-in customer cannot read, change or delete another customer's address, and cannot read another customer's wishlist or profile. If Medusa does not refuse, add the ownership check in our route.
3. Finding 02, 12: a review token is never returned in an HTTP response to someone who only typed an order number and an email. Two ways to get one: (a) a signed-in customer whose `customer_id` owns the order gets it directly; (b) anyone else gets "If that order exists we have emailed a review link" (same response and similar timing whether or not it exists) and the link goes to the order's email through the existing mail provider (in dev it lands in `logs/mail/`). Checking eligibility again does not invalidate a link that is still valid; a new link is issued only when the old one has expired or was consumed.
4. Finding 10: eligibility is decided per order line: the line's own fulfilment must be delivered. A delivered mug does not make an unshipped canvas on the same order reviewable.
5. Finding 11: one review per order line, enforced by a database unique constraint (migration). Submission creates the review, its photos and consumes the invite in one transaction; a duplicate returns 409. Test with two parallel submissions.
6. Finding 07: uploads carry a purpose (`personalisation`, `review`, `support`) and an owner key (cart or session for personalisation, invite id for review, ticket submission key for support), stored when the file is uploaded. A review or ticket accepts opaque upload ids only (not URLs), and the server checks purpose and owner before attaching. A personalisation upload can never be attached to a review. Test each cross-purpose attempt.

## Trust in headers, limits, sessions

7. Finding 05, 06, 18: one function `clientIp(req)` used everywhere. It reads `X-Forwarded-For` or `X-Forwarded-Host` only when the direct peer address is inside `TRUSTED_PROXY_CIDRS` (default: loopback and the compose network); otherwise it uses the socket address. Every storefront `/api` route that calls the backend forwards the shopper address the same way (today reviews and support do not, so all shoppers share one bucket). The rate limiter stores counters in Redis with an atomic increment and expiry (the existing Redis); in production a Redis failure refuses the limited request, in development it falls back to memory. Separate limits per route group for address, account email and recipient email.
8. Finding 16: every state-changing storefront `/api` route (POST, PUT, PATCH, DELETE) is refused unless `Origin` (or `Sec-Fetch-Site: same-origin`) matches the site and the content type is the one the route expects. One shared guard, one test that walks every route file and fails if a mutating handler does not use it.
9. Finding 17 (part): tests assert the session cookie is `HttpOnly`, `SameSite=Lax`, `Secure` in production, path `/`, and that its lifetime is not longer than the backend token lifetime. Write the token lifetime into `docs/DEPLOY.md`. Not now: a server-side session registry.
10. Finding 08: integration tests for password reset: token expires at the time the email states (the email wording is derived from the configured lifetime, not typed by hand), a used token is refused, a token for one email cannot reset another, a customer token cannot reset an admin. If any fails, fix it.
11. Finding 22 (part): registration that created the auth identity but failed to create the customer profile is completed on the next register or login attempt instead of leaving a dead account. Not now: hiding whether an email is registered (it needs email verification, which needs real SMTP).
12. Finding 21: the request size limit is enforced while the body streams, so a request without `Content-Length` is cut off at the same limit. Same limit in the storefront `/api` routes before parsing JSON.
13. Finding 20: uploads are checked by magic bytes (not by the declared type), limited in bytes and in pixels, re-encoded with EXIF removed (reuse the T04 personalisation pipeline), and limited to a small number at once per address. A scheduled job deletes uploads that were never attached after 24 hours. Test with a renamed non-image, an oversized image and a 20000 by 20000 pixel image.

## Reviews: honesty and counting

14. Finding 03: `apps/storefront/src/lib/jsonld.ts` uses `real_review_count` and `real_rating` only. No fallback to `review_count` or `rating`. Tests: demo only, mixed, real only, and a payload without the real fields (no rating markup).
15. Finding 04: prove with a test that production start-up refuses when any demo table holds a row and when `DEMO_DATA=1`, and that `scripts/prod-local.sh` covers it. The check exists in `startup-config.ts`; if a path skips it, close it.
16. Finding 13: imported reviews are not "verified purchase". Add a provenance field: `verified_order` (the review came through a token for a delivered line in our database), `imported` (CSV), `demo`. The badge "Verified purchase" renders only for `verified_order`. An imported review shows "Imported review" plus the source name. Only `verified_order` reviews count in JSON-LD.
17. Finding 14, 15: the import key is source plus the external review id (new required CSV column `external_id`), enforced by a unique index, so two reviews from one order both import and a re-run changes nothing. `approve` is true only when the body value is exactly boolean `true`; any other type is a 400.
18. Finding 25: imported review photos are local files copied into our storage by the import tool; remote URLs are rejected. Confirm by test that review and ticket text is rendered as text everywhere, including the admin list.
19. Finding 09: the voter id is a cookie the server issues and signs (HMAC); an unsigned or missing value gets a new signed cookie and that request counts once. A unique index on `(review_id, voter_hash)`. A per-address limit on votes through item 7. A signed-in customer votes by customer id.
20. Finding 26: public review lists page and filter in the database. Rating summaries (count, average, per-star counts, per product and site-wide, real and demo kept apart) come from an aggregate table updated when a review is approved, hidden or deleted, with a rebuild command. The product endpoint returns at most 12 photos plus a total.
21. Finding 29: `deleteReviewArtifacts` deletes the first page repeatedly until none remain (today it skips rows after each delete). Test with 450 votes.

## Support and promo

22. Finding 19, 28: the ticket confirmation email does not repeat the shopper's message. Limit tickets per recipient email and per address. The success screen says the ticket was received and shows the reference; it mentions an email only when the send was accepted. Submission carries an idempotency key so a retry does not create a second ticket.
23. Finding 30: the promo banner fails closed: unknown or missing status means no banner; a placeholder promo never shows in production; the banner shows only when the same code would be accepted at checkout for a plain cart today.

## Not now (deliberate)

- Finding 24 (wishlist race on two devices): low harm, revisit with a relational wishlist later.
- Finding 17 server-side session revocation, finding 22 enumeration-proof registration: after real SMTP exists.

## Contract checked by the gate

- `grep -c "review_count" apps/storefront/src/lib/jsonld.ts` counts only `real_review_count`.
- `apps/backend/src/api/store/pod/account/orders/route.ts` contains no comparison against an order `email`.
- `apps/backend/src/api/admin/reviews/route.ts` does not contain `Boolean(body.approve)`.
- `apps/backend/src/api/store/pod/reviews/check-eligibility/route.ts` never puts `token` in a response for the unauthenticated path (tested by the suite, and the gate runs the backend and storefront unit tests as before).
