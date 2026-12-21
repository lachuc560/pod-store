# T14: fixes from the re-review (ChatGPT: code 72/100, was 49)

Full text: `docs/review/chatgpt-T12b.md` (new findings N01 to N15 and the status table for 01 to 30). Claude triaged; do every item. No new features. Each item needs a test that fails before and passes after; tests that concern constraints, transactions or races run against the real Postgres and Redis in the `podstore` compose project, not mocks. Report: `docs/tasks/T14-report.md`.

## Uploads and attachments (a paid order must never lose its photo)

1. N01: the cleanup job claims a row with a conditional update (`status = 'deleting'` where it is still unattached and older than 24 hours) and deletes only rows it claimed. Every attach operation (cart line, order, review, ticket) refuses an upload that is not `ready` and sets `attached` in the same statement. Test: run cleanup and attach concurrently 50 times; an attached upload is never deleted and its file still exists.
2. Earlier finding 07: prove with tests that a personalisation upload is checked for owner and purpose when a cart line is added, when it is edited, at checkout completion and when the print file is built; a photo uploaded in another cart or session is refused at each point. Uploads referenced by a placed order are marked `attached` with the order id and are never eligible for cleanup.
3. N02: review submission binds its photos inside the same transaction that creates the review and consumes the invite. If binding fails, nothing is committed and the shopper can retry with the same link.
4. N03: ticket creation and attachment binding are one transaction. If binding fails the ticket is not created and the shopper sees a clear retry message; no silent `catch`.
5. N13: if writing the upload row fails after the file was stored, the file is deleted. A weekly reconciliation job lists stored files without a row and removes those older than 7 days (dry-run flag, logged count).

## Redis, proxies, origins

6. N04: delete the hand-written Redis protocol client in `lib/redis-client.ts` and use `ioredis` (already installed for Medusa; pin the same version) with one shared connection, `enableOfflineQueue: false` for limiter commands and a short command timeout. Keep the fail-closed rule in production. Test with a Redis that requires a password and database 1, and with a restart of the Redis container in the middle of a burst.
7. N05, 18: one trust chain, written down in `docs/DEPLOY.md`. Caddy overwrites `X-Forwarded-For` with the peer address (never appends a client value). The storefront takes the shopper address only from that header when the peer is Caddy (same `TRUSTED_PROXY_CIDRS` rule as the backend) and otherwise from the socket; it signs what it forwards with a shared secret header (`X-BFF-Auth`, HMAC over address and timestamp, 60 second life) and the backend accepts a forwarded shopper address only with a valid signature. `prod-local.sh` adds a smoke check: a request through Caddy with a forged `X-Forwarded-For` is limited by the real address.
8. N15, 16: in production the allowed origins are exactly the configured `STORE_URL` (and `ADMIN_URL` for admin); nothing is derived from `Host` or `X-Forwarded-Host`. Start-up refuses a missing or non-https `STORE_URL` unless the domain is localhost. In development localhost origins are allowed.
9. 04: prove with a test that the production start-up path actually calls the demo checks before listening (spawn the built server with a demo row present and expect a non-zero exit naming `demo_data_rows`). Show the call site in the report.
10. 21: multipart upload size is enforced while streaming in the storefront route as well as the backend. N14: `readBoundedJsonBody` returns an error unless the parsed value is a plain object; every route validates its fields with a schema (reuse the validator already in the project).

## Reviews

11. 09: together with T13 item 6, a signed-in vote is unique per customer. State the anonymous limit in the report.
12. 11, 14: migrations exist for the unique constraints (one review per order line; import key `source + external_id`; one helpful vote per `review_id + voter_hash`). A test queries `pg_indexes` for each and proves a duplicate insert fails in the database.
13. 12, N11: creating an invite uses an upsert on a unique key so two parallel checks produce one invite. The unauthenticated eligibility answer is sent first; the email is queued through the existing outbox and sent afterwards, so the response time does not depend on whether the order exists. Test: 20 timings each way differ by less than 30ms on average.
14. N07, 26: topic filtering happens in the database before paging. Store topics per review in a small table (`review_id`, `topic`) filled when a review is approved or imported, with a backfill command. No hidden cap of 30 behind a requested 500: a limit above the maximum is a 400.
15. N08, N12: site-wide and per-type summaries come from SQL `GROUP BY` queries over the aggregate table, not from loading rows into memory. Moderating one review updates that product's aggregate with counter deltas inside the same transaction; the site aggregate is derived by a query, never recomputed by scanning all reviews.
16. N09, N10: the photo total counts only photos of approved, visible reviews (same conditions as the gallery). The product is resolved from the URL handle, not from the first review in the page; gallery and topic chips come from the whole eligible set and do not change with the page or filter.
17. N06, 28: a ticket idempotency key is scoped to the submitter (email plus key) with a fingerprint of the payload; the same key with a different payload is a 409.

## Still deferred (deliberate)

- 24 relational wishlist, 17 server-side session revocation, 22 enumeration-proof registration: after real SMTP exists. 08 and 23 are covered by the tests added in T12-fixes (name them in the report so the next reviewer can see them).
