# T05: checkout in test mode, order emails, order tracking

Depends on T04. No live keys exist. Everything must work with the provider's test mode when keys are present and with a built-in `manual-test` payment provider when they are not. Never invent keys.

## Items

1. Payment providers configured from env: Stripe (card, wallets) and PayPal, each enabled only when its keys are set. A development-only provider `manual-test` that authorises instantly is enabled only when `NODE_ENV` is not production; a test proves it is absent in production config.
2. Checkout at `/checkout`, one page with three steps that collapse when complete: contact (email, optional marketing consent unchecked by default), shipping address (US states listbox, postal code validation, autocomplete attributes), delivery method with the date estimate, payment, review. Inline validation on blur, error summary on submit, every field labelled. Guest checkout is the default; no forced account.
3. Order summary beside the form from 990px and collapsible on phones: personalised previews, answers, discount code field (Medusa promotions) with clear error text, shipping, tax line, total.
4. Shipping options and prices per region from `data/shipping.json` seeded idempotently. Tax: Medusa tax module with a clearly marked placeholder rate table in `data/tax.json` (`"placeholder": true`).
5. Order confirmation page and a transactional email (order placed) rendered from one template with the personalised previews. Emails go through the Medusa notification module; in development they are written as `.html` files to `logs/mail/`, with a provider adapter for SMTP read from env.
6. Order tracking at `/track-order`: order number plus email, rate-limited, shows the status timeline (placed, in production, shipped, delivered) and tracking link when present. It reveals nothing when the pair does not match.
7. Webhook routes for Stripe and PayPal with signature verification and idempotent handling; tests with signed fixture payloads, including a replay and a bad signature.
8. Security: rate limits on newsletter, tracking, upload and checkout routes; server-side recalculation of every total (a test tampers with a price in the request and the order still uses the server price); no card data touches our server.
9. Playwright: full guest order with `manual-test` for a personalised product and an apparel product, a declined discount code, address validation errors, tracking lookup with right and wrong email; at 390px and 1280px.

## Acceptance

- `bash scripts/gate.sh` prints `GATE: PASS`.
- A test order exists in the database with line metadata intact, and its confirmation email file is in `logs/mail/`.
- The report states plainly that Stripe and PayPal were not exercised if no test keys were present.

Write `docs/tasks/T05-report.md`.

## Additions after the T04 review

- Validate every personalised line again when the cart is completed (same function as at add time) and refuse completion on failure; the order lines keep `_snapshot`.
- Idempotency keys on payment session creation and cart completion; a repeated request returns the first result.
- Rate limits live in one middleware used by search, newsletter, upload, tracking, cart and checkout routes.
- `/checkout` with an empty cart renders a page (HTTP 200, one `h1`) that sends the shopper back to the shop; the gate opens it.
- `data/site.json` statements used in checkout (returns, delivery) keep their `placeholder` flags.
