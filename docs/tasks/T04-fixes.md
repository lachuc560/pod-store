# T04 fixes: after cross-review (ChatGPT: code 46/100, experience 61/100)

Full review: `docs/review/chatgpt-T04.md` (finding ids A01 to A54, B01 onward). Claude triaged it. Do every item; each code item needs a test that fails before and passes after. Report in `docs/tasks/T04-fixes-report.md`.

## Personalisation integrity

1. (A01) The server stores only canonical data. The cart validation step computes the normalised answers and the line keeps exactly those; a request whose `_data` differs from its normalised form after trimming is rejected with a clear message. Nothing the client sends beyond `_template`, `_data`, `_config` is kept in line metadata.
2. (A04, A05, A07) Fail closed: a line for a product with a personalised template and missing template, design or link is rejected; a line for a non-personalised product that carries any personalisation key is rejected; the same checks run on line update, not only on add.
3. (A06) Limits enforced on the server: `_data` at most 8 KB serialised, at most 40 answers, text length from the field (one shared default length constant used by browser and server, A34), line metadata at most 12 KB.
4. (A28 to A32) Conditions are evaluated only from validated values of declared fields, in dependency order. The config validator rejects references to unknown fields and cycles. Count accepts integers in range only; choice accepts exactly one declared option value.
5. (A14, A15, A17, A18) The resolved config is checked at runtime with one strict schema shared by validator, backend and browser (finite numbers in range, known field types, ids matching `[a-z][a-z0-9_]{0,31}`, asset paths under the image root, no external URLs). Maps keyed by field id use `Map` or null-prototype objects. The SVG builder formats every number through one helper that rejects non-finite values and escapes every string.
6. (A35, A36) The fingerprint is the first 16 hex characters of SHA-256 over the canonical JSON of the whole resolved config (fields, stage, layouts, fonts, template handle and version).
7. (A47) When a line is added, the server stores an immutable `_snapshot` id pointing at a `personalisation_snapshot` row in the `pod` module: resolved config, canonical answers, template handle and version, variant id, selected supply source. Orders keep the snapshot. Editing a line creates a new snapshot.
8. (A37, A44, A53) No silent fallback: editing a line whose saved option no longer exists asks the shopper to choose again; a missing variant is an error, never the first variant; the preview stage follows the selected variant when the template defines per-variant stage images.

## Uploads

9. (A02, A08, A12) An `upload` model in the `pod` module records id, storage key, byte size, pixel size, content type, owner token and created time. The owner token is an httpOnly cookie set on first upload. A photo answer must reference an upload row owned by the same token (or already attached to that cart). Reads require the owner token or a signed URL valid for 10 minutes; responses are `Cache-Control: no-store`. Order and admin access go through signed URLs.
10. (A09, A10, A13) Limits: 20 MB per file, 60 megapixels, one file per request, total request size capped at the proxy route and the backend, at most 4 image decodes in flight, at most 20 uploads per owner token per hour. Decode with a pixel limit, strip metadata, re-encode to JPEG or PNG, reject animated and multi-frame files.
11. (A33, A52) The server enforces the field's `minPx` against the stored pixel size and marks the line `low_resolution` when the template allows a warning instead of a block.
12. (A11) A scheduled job deletes uploads older than 7 days that are not attached to a cart or order, and logs the count.

## Cart

13. (A19, A23) Cart and owner cookies are httpOnly, SameSite=Lax, Secure when not on localhost. A backend error never clears or replaces the cart cookie; the shopper sees a retry state.
14. (A21, A25, A26) Group add is all-or-nothing in one backend call. Batches are capped at 12 lines and quantity at 50 per line. Every route handler validates its body with a schema; no type assertions on request input.
15. (A22) Two first-time adds in parallel end in one cart (serialise cart creation per browser).
16. (A43) Subtotal, shipping estimate and totals shown in the cart come from the backend cart, never computed in the browser.

## Delivery estimate

17. (A38, A39, A40, A41, A42, A45) Business days skip weekends and the dates in `data/site.json` `nonWorkingDays`. Dates are computed in the supplier's ship-from time zone with a daily cutoff hour from `data/shipping.json`. The order-by date for a holiday is the last day whose latest arrival is at least one day before the holiday. A route with no transit entry returns no estimate and the page says delivery time is confirmed at checkout. Min greater than max is a validation error. The destination country comes from the region's country list and the shopper's choice, never from the currency.

## Shopper experience

18. (B03) On personalised products the main gallery image is the live preview. One continuous buying column beside it: title, price with "Personalisation included", options, the personalisation fields, quantity and Add to cart, then delivery. No second large image further down. On phones the preview stays pinned at the top in a compact height while the fields are being edited.
19. (B05) Required fields start empty. Sample values appear as placeholders and as ghost text in the preview until the shopper types. "All details added" appears only after the shopper has supplied every required answer. A test proves a fresh page cannot add to cart without typing.
20. (B04) The sticky buy bar appears only after the main button has scrolled above the viewport, respects the safe area, and never covers a focused field. While details are incomplete it reads "Personalise" and scrolls to the first missing field.
21. (B06) Above Add to cart on personalised products, one line: "Check spelling, dates and photo placement. We print exactly what you see." The cart line shows the same preview and the answers.
22. (B07, B09) The delivery block leads with one line: arrival window, ship-from, shipping price from the backend. Production and dispatch dates sit behind a "Delivery details" disclosure. When sizes differ in price the size buttons show the price.
23. (B01) Illustrated placeholder mockups for apparel and decor are marked `"demo": true` on the design. Demo products are visible only when `DEMO_CATALOG=1` (set in development env files) and carry a "Sample design" label; they are excluded from sitemaps later. Tests that need apparel set the flag.
24. (B08) No fake reviews or badges. Add a "Need help?" link to a contact page stub and show the returns statement from `data/site.json` next to the buy button, marked placeholder there.

## Not now

- Real glyph measurement for text fitting and font embedding checks (A48 to A51): done in T06, where the print builder and the preview share one layout module and are compared pixel by pixel.
- Idempotency keys on cart mutations (A24): T05 adds them to checkout and order placement.
- Rate limiting across public routes (A27): T05.

## Acceptance

`bash scripts/gate.sh` prints `GATE: PASS`. Refresh the six screenshots in `docs/screens/T04/`.
