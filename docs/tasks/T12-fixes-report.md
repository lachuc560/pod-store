# T12-fixes report

## Item status

1. DONE: Removed email matching from `apps/backend/src/api/store/pod/account/orders/route.ts` and switched to DB-filtered, sorted, paged `listAndCountOrders({ customer_id })` with batched `queryOrdersByIds`; updated checkout (`apps/backend/src/api/store/pod/checkout/complete/route.ts`, `contact-address/route.ts`, and storefront proxies) so signed-in checkout rejects foreign carts (403) and transfers guest carts to `customer_id` via `transferCartCustomerWorkflow`. Verified by `t12-security-fixes.spec.ts`, live `scripts/test-t12-security-integration.mjs`, and `apps/storefront/e2e/t12-home-listing-accounts.spec.ts`.
2. DONE: Added explicit address ownership verification against `fetchCustomerMe` in `apps/storefront/src/app/api/account/addresses/[id]/route.ts` and proved cross-customer isolation for addresses, wishlist, and profile in live integration tests (`scripts/test-t12-security-integration.mjs`).
3. DONE: Hardened `apps/backend/src/api/store/pod/reviews/check-eligibility/route.ts` so only an authenticated `customer_id` owner receives a review token in HTTP responses; unauthenticated callers always get the uniform `"If that order exists we have emailed a review link."` response with timing normalization and delivery via `Modules.NOTIFICATION` (`logs/mail/` in dev). Re-checks reuse still-valid unused invites via `getOrCreateStableReviewInvite` without invalidating active links; updated `WriteReviewDialog.tsx` and storefront proxy. Verified by `t12-security-fixes.spec.ts` and `t11-product-reviews-support.spec.ts`.
4. DONE: Enforced per-order-line delivery eligibility (`getDeliveredOrderLineIds` in `apps/backend/src/modules/reviews/eligibility.ts`) using per-line fulfillment delivery state (`order.fulfillments[].items` and `FulfilOrderLine`/`FulfilRequest`) so a delivered mug never makes an unshipped canvas on the same order reviewable. Verified by `t12-security-fixes.spec.ts`.
5. DONE: Added unique index `IDX_pod_review_order_line_id_unique` on `pod_review(order_line_id)` in `apps/backend/src/modules/reviews/migrations/Migration20261203150100.ts` and transactional `submitVerifiedReviewAtomic` in `apps/backend/src/modules/reviews/service.ts` returning HTTP 409 on parallel duplicate submissions. Verified by parallel submission test in `t12-security-fixes.spec.ts`.
6. DONE: Added `purpose` (`personalisation | review | support`), `owner_key`, `attached_entity_type`, and `attached_entity_id` to `Upload` (`apps/backend/src/modules/pod/models/upload.ts`, `Migration20261203150000.ts`); updated `uploads/route.ts`, `uploads/[id]/route.ts`, `reviews/submit/route.ts`, `support/tickets/route.ts`, and storefront callers to issue and accept opaque upload IDs only, verify purpose and owner before attaching, and keep personalisation/support uploads strictly private. Verified cross-purpose rejections in `t12-security-fixes.spec.ts`.
7. DONE: Implemented trusted-proxy-aware `clientIp(req)` and `trustedForwardedHost(req)` in `apps/backend/src/lib/client-ip.ts` (gating `X-Forwarded-For`/`X-Forwarded-Host` on `TRUSTED_PROXY_CIDRS`), zero-dependency atomic Redis rate limiter (`apps/backend/src/lib/redis-client.ts`, `apps/backend/src/api/rate-limit.ts`) that fails closed (503) in production and falls back to memory in development, per-route-group IP/account-email/recipient-email buckets in `apps/backend/src/api/middlewares.ts`, and `forwardShopperIpHeaders` across storefront `/api` routes. Verified by `t12-security-fixes.spec.ts`.
8. DONE: Added shared `guardMutatingRequest` (`Origin` / `Sec-Fetch-Site: same-origin` plus expected `Content-Type` validation) in `apps/storefront/src/lib/api-guard.ts`, applied it to every `POST`/`PUT`/`PATCH`/`DELETE` handler under `apps/storefront/src/app/api/**`, and updated `apps/backend/src/lib/storefront-revalidate.ts` to send `Origin`. Verified by route-walker unit test in `apps/storefront/src/lib/__tests__/t12-security-fixes.test.ts` and live checks in `scripts/test-t12-security-integration.mjs`.
9. DONE: Aligned `SESSION_COOKIE_MAX_AGE_SECONDS` (86400s) in `apps/storefront/src/lib/cookie-options.ts` with backend `jwtExpiresIn` (`"1d"` default in `apps/backend/medusa-config.ts`), enforced `HttpOnly`, `SameSite=Lax`, `Secure` in production, and `path=/`, and documented token lifetimes and proxy trust in `docs/DEPLOY.md` (Section 8b). Verified by `apps/storefront/src/lib/__tests__/t12-security-fixes.test.ts` and live `scripts/test-t12-security-integration.mjs`.
10. DONE: Derived password reset expiry phrasing dynamically from the JWT `exp - iat` lifetime in `apps/backend/src/subscribers/customer-password-reset.ts` and enforced reset token `entity_id` email match before Medusa consumes the single-use `jti` (`apps/backend/src/api/middlewares.ts` and `apps/storefront/src/app/api/account/reset-password/route.ts`). Verified expiry wording, wrong-email refusal, customer-vs-admin token refusal, expired token refusal, single-use replay refusal, and login with the new password in `t12-security-fixes.spec.ts` and live `scripts/test-t12-security-integration.mjs`.
11. DONE: Updated `apps/storefront/src/app/api/account/register/route.ts` and `login/route.ts` to detect an auth identity missing a customer profile, complete `/store/customers` creation, and re-authenticate on the next register or login attempt. Verified by `apps/storefront/src/lib/__tests__/t12-security-fixes.test.ts`.
12. DONE: Added streaming byte-count enforcement without relying on `Content-Length` in both backend (`enforceStreamingBodyLimit` in `apps/backend/src/api/middlewares.ts`) and storefront (`readBoundedJsonBody` in `apps/storefront/src/lib/api-guard.ts` wired into storefront JSON routes). Verified chunked oversized payload rejection (413) in `t12-security-fixes.spec.ts` and `apps/storefront/src/lib/__tests__/t12-security-fixes.test.ts`.
13. DONE: Hardened upload handling (`apps/backend/src/lib/upload-security.ts`, `apps/backend/src/api/middlewares.ts`, `apps/backend/src/api/store/pod/uploads/route.ts`, `apps/backend/src/jobs/cleanup-abandoned-uploads.ts`) with disk-backed multer storage, magic-byte validation, byte and pixel caps, EXIF-stripping re-encoding, per-address concurrency slots, and 24-hour unattached upload cleanup skipping attached records. Tested renamed non-image, oversized file, and 20000x20000 pixel image in `t12-security-fixes.spec.ts`.
14. DONE: Updated `apps/storefront/src/lib/jsonld.ts` to read `real_review_count` and `real_rating` only with no fallback to `review_count` or `rating`. Verified demo-only, mixed, real-only, and missing-real-fields cases in `apps/storefront/src/lib/__tests__/jsonld.test.ts` and stage-9 gate check.
15. DONE: Hardened `apps/backend/src/lib/startup-config.ts` to fail closed if `DATABASE_URL` is missing in production, confirmed `validateStartupConfigLoader` runs at backend startup, added check 4c in `scripts/prod-local.sh` proving production refuses startup when `pod_review` holds an `is_demo=true` row, and ran `bash scripts/prod-local.sh` to `SMOKE: PASS` (`logs/prod-local.log`). Verified in `t12-security-fixes.spec.ts`.
16. DONE: Added `provenance` (`verified_order | imported | demo`) across the `Review` model, migration (`Migration20261203150100.ts`), service, APIs, storefront (`formatReviewVerificationLabel` in `apps/storefront/src/lib/filters.ts`, `ProductReviewsStatic.tsx`, `ProductReviewsSection.tsx`, `ReviewsHubClient.tsx`, `HomeReviewsSection.tsx`), and admin UI (`apps/backend/src/admin/routes/reviews/page.tsx`). `"Verified purchase"` renders only for `verified_order`; imported shows `"Imported review (<source>)"`; only `verified_order` reviews count in JSON-LD real aggregates. Verified by `t12-security-fixes.spec.ts` and `apps/storefront/src/lib/__tests__/t12-security-fixes.test.ts`.
17. DONE: Required `external_id` on review imports (`apps/backend/src/api/admin/reviews/route.ts`, `tools/reviews/import.mjs`, `data/reviews/import/example.csv`, `tools/reviews/test/fixtures/valid.csv`), added unique index `IDX_pod_review_source_external_id_unique` on `(source, external_id)`, and enforced strict boolean `approve` (`typeof body.approve !== "boolean"` returns 400; `approve = body.approve === true`). Verified by `review-import.spec.ts`, `tools/reviews/test/import.test.mjs`, and stage-9 gate check.
18. DONE: Rejected remote `http(s)://` photo URLs in review import (`tools/reviews/import.mjs` and `apps/backend/src/api/admin/reviews/route.ts`), ingested local photo files into `Modules.FILE`, and verified by test (`apps/storefront/src/lib/__tests__/t12-security-fixes.test.ts`) that all storefront and admin review/ticket views render text safely without `dangerouslySetInnerHTML` or `.innerHTML`.
19. DONE: Implemented HMAC-signed `pod_voter` cookie and customer-ID voter hashing (`issueSignedVoterCookie`, `verifySignedVoterCookie`, `hashCustomerVoterId` in `apps/backend/src/modules/reviews/eligibility.ts`), wired into `apps/backend/src/api/store/pod/reviews/[id]/helpful/route.ts` and `apps/storefront/src/app/api/reviews/[id]/helpful/route.ts`, enforced unique `(review_id, voter_hash)` and per-address rate limiting. Verified in `t12-security-fixes.spec.ts`.
20. DONE: Added `ReviewAggregate` (`pod_review_aggregate` table in `Migration20261203150100.ts`) separating verified, real, and demo counts/sums/per-star counts per product and site-wide, updated on approve/reject/delete, added `pnpm --filter backend run reviews:rebuild-aggregates` (`apps/backend/src/scripts/rebuild-review-aggregates.ts`), moved public review listing pagination/filtering to DB queries, and bounded product photos to at most 12 plus `total_photos`. Verified in `t12-security-fixes.spec.ts`.
21. DONE: Fixed `deleteReviewArtifacts` in `apps/backend/src/modules/reviews/service.ts` to repeatedly query with `skip: 0` until empty instead of advancing offset after deletes. Tested with 450 votes in `t12-security-fixes.spec.ts`.
22. DONE: Updated `SupportTicket` (`apps/backend/src/modules/support/models/support-ticket.ts`, `Migration20261203150200.ts`, `service.ts`, `api/store/pod/support/tickets/route.ts`, and `apps/storefront/src/app/support/SupportPageClient.tsx`) to omit the shopper's message from confirmation emails, enforce unique `Idempotency-Key`, apply per-IP and per-recipient-email rate limits, and record/display confirmation email wording only when `email_sent === true`. Verified in `t12-security-fixes.spec.ts` and `t11-product-reviews-support.spec.ts`.
23. DONE: Hardened `apps/backend/src/api/store/pod/promo/active/route.ts` to fail closed on missing or unknown status, hide placeholder promos in production, and verify campaign dates/budget, positive `application_method` value, and plain-cart applicability rules. Verified in `t12-security-fixes.spec.ts`.

## Additional verification notes

- Product page Lighthouse mobile LCP was also improved (`2504ms -> 2376ms`, `performance=98`, `cls=0.0032`) after removing redundant `<Suspense>` streaming flush overhead and trimming unused serialized fields from `slimDetail` in `apps/storefront/src/app/[productSlug]/page.tsx`.
- Live integration suite `node scripts/test-t12-security-integration.mjs`: passed all checks (CSRF, session cookies, cross-customer isolation, password reset lifecycle, signed-in checkout ownership).
- Review importer test `node --test tools/reviews/test/import.test.mjs`: 3/3 passed.
- Local production smoke test `bash scripts/prod-local.sh`: passed (`SMOKE: PASS` in `logs/prod-local.log`, including demo-row startup refusal check 4c).
- Skills loaded: `performance` (`~/.agents/skills/performance/SKILL.md`) for the product page Lighthouse LCP diagnosis and fix.

## Last 30 lines of `bash scripts/gate.sh` output

```text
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
PASS  sitemap index
PASS  robots.txt disallows checkout
PASS  Product JSON-LD on product page
PASS  no rating markup without reviews
PASS  no third-party scripts
INFO  lighthouse /: perf=100 lcp_ms=1388 cls=0.0
INFO  lighthouse /shop/mug: perf=100 lcp_ms=1204 cls=0.0
INFO  lighthouse /wreath-ornament-pprod_01M8VT8WKGJ222P81NN6BDPA70: perf=98 lcp_ms=2376 cls=0.0032
PASS  lighthouse budget
PASS  production compose file is valid
PASS  no keys in production example env
PASS  production smoke test log
PASS  structured data uses real review fields only
PASS  account orders authorised by customer id only
PASS  review import approve is strict
PASS  site header is not sticky

GATE: PASS
```

## Could not verify

- None for items 1 to 23 (all 23 items were verified via unit tests, live integration tests, Playwright E2E, `scripts/prod-local.sh`, and `scripts/gate.sh`).
- Deliberately excluded per `docs/tasks/T12-fixes.md` ("Not now"): Finding 24 (wishlist race on two devices), Finding 17 server-side session revocation, and Finding 22 enumeration-proof registration.
