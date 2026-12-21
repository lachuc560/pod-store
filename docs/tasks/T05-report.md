# T05 Report: Checkout in test mode, order emails, order tracking

## Items

1. DONE - Payment providers configured strictly from env in `apps/backend/src/lib/payment-config.ts` and `apps/backend/medusa-config.ts`: Stripe (`@medusajs/medusa/payment-stripe`) only when `STRIPE_API_KEY` is set, PayPal (`apps/backend/src/modules/payment-paypal`) only when `PAYPAL_CLIENT_ID` and `PAYPAL_CLIENT_SECRET` are set, and dev-only `manual-test` (`apps/backend/src/modules/payment-manual-test`) enabled only when `NODE_ENV !== "production"` (unit tested in `apps/backend/src/lib/__tests__/payment-config.spec.ts`).
2. DONE - One-page progressive guest checkout at `/checkout` (`apps/storefront/src/app/checkout/CheckoutClient.tsx`) with three collapsible steps (contact with unchecked-by-default marketing consent + US shipping address with accessible `Listbox` for US states, postal validation, and `autocomplete` attributes; delivery method with date estimate; payment and review), inline validation on blur, error summary on submit, and explicit labels on every field.
3. DONE - Order summary (`apps/storefront/src/app/checkout/CheckoutSummary.tsx`) beside the form from 990px and collapsible on phones, showing personalised SVG previews, answers, Medusa promotion discount code input with clear error messages, subtotal, shipping, placeholder tax line, and live recalculated total.
4. DONE - Shipping options seeded idempotently from `data/shipping.json` and Medusa Tax Module seeded idempotently from `data/tax.json` (`"placeholder": true`) via `apps/backend/src/scripts/seed-checkout.ts` (and wired into `seed-base.ts`), with `provider_id: "tp_system"` on top-level tax regions and sample promotion `WELCOME10`.
5. DONE - Shared order confirmation template in `packages/personalizer/src/order-confirmation.ts` powers both `/order/[id]` (`apps/storefront/src/app/order/[id]/page.tsx`) and the `order-placed` transactional email dispatched through Medusa's Notification Module (`apps/backend/src/modules/notification-mail`) to `logs/mail/*.html` in development, with an env-driven SMTP adapter (`smtp-client.ts`) verified against a local mock SMTP server.
6. DONE - Order tracking at `/track-order` (`apps/storefront/src/app/track-order/TrackOrderClient.tsx`) backed by rate-limited `POST /store/pod/orders/track`, displaying the four-step timeline (Order placed, In production, Shipped, Delivered) and carrier tracking link when present, while returning a uniform 404 message revealing nothing on mismatch.
7. DONE - Webhook routes at `POST /webhooks/stripe` and `POST /webhooks/paypal` with raw-body capture, HMAC-SHA256 / CRC32+RSA-SHA256 signature verification (`apps/backend/src/lib/webhook-verify.ts`), and DB idempotency via `PodWebhookEvent`; unit tested in `apps/backend/src/lib/__tests__/webhooks.spec.ts` with signed fixtures, replays, and bad signatures.
8. DONE - Security hardening: shared rate-limit middleware (`apps/backend/src/api/rate-limit.ts`) applied across search, newsletter, upload, tracking, cart, and checkout routes in `apps/backend/src/api/middlewares.ts`; server-side total recalculation proven by a price-tampering E2E test; raw card fields rejected server-side and never rendered in checkout DOM.
9. DONE - Playwright suite `apps/storefront/e2e/checkout-orders.spec.ts` verified at 390px and 1280px (22/22 storefront E2E tests passing): empty checkout, full guest order with `manual-test` for a personalised ornament and an apparel hoodie, declined discount code, address validation errors, confirmation page + `logs/mail/*.html` check, tracking lookup with right and wrong email, and screenshots saved under `docs/screens/T05/`.

## Additions after the T04 review

- DONE - Personalised lines are re-validated at cart completion via `validateCartLinesForCompletion` in both `completeCartWorkflow.hooks.validate` (`apps/backend/src/workflows/hooks/validate-personalisation.ts`) and `POST /store/pod/checkout/complete`; invalid/tampered lines refuse completion and valid order lines retain `_snapshot` in the database.
- DONE - `Idempotency-Key` handling backed by `PodIdempotencyKey` (`apps/backend/src/lib/idempotency.ts`) applied on `POST /store/pod/checkout/payment-session` and `POST /store/pod/checkout/complete`; repeated requests return the first result identically and mismatched payloads return HTTP 409.
- DONE - Single shared rate-limit middleware (`apps/backend/src/api/rate-limit.ts`) mounted on search, newsletter, upload, tracking, cart, and checkout routes in `apps/backend/src/api/middlewares.ts`.
- DONE - `/checkout` with an empty cart renders HTTP 200 with one `h1` and a link back to the shop; verified by both `scripts/gates/ui-check.mjs` (320px, 390px, 1280px) and Playwright E2E.
- DONE - `data/site.json` statements used in checkout (returns and delivery) preserve their `"placeholder": true` flags.

## Last 30 lines of `bash scripts/gate.sh`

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

GATE: PASS
```

## Not verified live

- Stripe and PayPal payment providers were not exercised against live/sandbox provider APIs because no Stripe or PayPal test keys were present in `.env`. Their environment gating, provider adapters, and webhook signature verification/replay handling were verified via unit tests with signed fixtures (`payment-config.spec.ts` and `webhooks.spec.ts`).
- External SMTP email delivery was not exercised against an external mail server because `SMTP_HOST` is unset in `.env`. In development, emails were written to `logs/mail/*.html` via Medusa's Notification Module, and the SMTP client adapter was verified against a local mock TCP SMTP server in `checkout-security.spec.ts`.
