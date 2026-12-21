# T04: product page, personaliser, cart

Depends on T03.

## Items

1. `packages/personalizer`: port `~/Documents/13_Dev-Projects/keepsake-pod-theme/assets/pod-personalizer.js` to a framework-free TypeScript web component `<pod-personalizer>` that takes its config as a property, renders the live preview, validates, and emits a `change` event with `{ valid, data, fingerprint }`. Remove everything Shopify-specific (Dawn form wiring, line item properties, Liquid fallbacks). Keep every field type: text, photo, choice, list, count, conditional fields, per-count layouts, in-browser background removal. Port its CSS to read `packages/tokens`. Unit tests for validation, conditional fields, layouts by count and the fingerprint.
2. Photo uploads: a backend route accepts an image (type and size checked on the server, max 20 MB, re-encoded, stored under an unguessable key through the Medusa file module) and returns an id; the personaliser sends the id, never a data URL, to the cart.
3. Product page `/[slug]-p[id]`, server-rendered: gallery (thumbnails, swipe on phones, zoom), title, rating only with data, price, option pickers as button groups with sold-out and selected states, size chart in a dialog when the template has one, the personaliser inline for personalised templates with the preview pinned beside the form from 990px, quantity, Add to cart, delivery estimate, "Same design on" siblings, details accordion (materials, care, production), order FAQs from `data/site.json`, related products from the search API.
4. Delivery estimate: computed on the server from the chosen supply source's production days and ship-from, and a `data/shipping.json` table of transit days by destination country; shows production, shipped and arrival date range for the shopper's country (from region), and an order-by date for the next holiday in `data/site.json`.
5. Cart: Medusa cart in a cookie, created lazily. Line metadata carries `_template`, `_data`, `_config`. The backend rejects, through a workflow hook or validation step, a personalised line whose data is missing, fails the template's validation, or whose fingerprint does not match the current config. Cart drawer and `/cart` page: thumbnail of the personalised preview, the answers listed in plain words, edit (reopens the personaliser with the saved answers), quantity, remove with undo, subtotal, shipping estimate, free-shipping progress only if a threshold is set in `data/site.json`.
6. Group order: on apparel products, "Add another size" rows let a shopper add several size and colour combinations of the same design in one action.
7. Sticky buy bar on phones with a solid background, shown when the main button scrolls out of view.
8. Playwright: add a plain apparel product; add a personalised product with the longest allowed text; try to add a personalised product through the API with no data (must fail); edit a personalised line; group order of three sizes; all at 390px and 1280px.

## Acceptance

- `bash scripts/gate.sh` prints `GATE: PASS`.
- For every personalised template, the test fills each field to its maximum length and the preview text stays inside the print area (measured, not eyeballed).
- Screenshots of two product pages and the cart at 390px and 1280px in `docs/screens/T04/`.

Write `docs/tasks/T04-report.md`.

## Contract checked by the gate

- Test ids on the product page: `add-to-cart`, `delivery-estimate`; the personaliser renders as a `<pod-personalizer>` element on personalised products.
- `packages/personalizer` has a `test` script.
- The gate opens the first product on `/shop/ornament` and `/cart` at 320, 390 and 1280px with the same checks as T03.
