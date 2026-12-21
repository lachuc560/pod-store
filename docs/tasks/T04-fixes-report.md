# T04 Fixes Report

1. DONE (A01: `checkCanonicalPersonaliserData` and `validateAndSnapshotPersonalisation` reject requests whose `_data` differs from canonical normalized form after trimming, store only canonical normalized `_data`, and reject/strip any client-supplied metadata keys outside `_template`, `_data`, `_config`; verified in `validate-personalisation.spec.ts` and `product-cart.spec.ts`)
2. DONE (A04, A05, A07: fail-closed validation rejects missing variants, missing template or design links, and any personalisation metadata key on non-personalised products across create, add, and update cart hooks and routes; verified in `validate-personalisation.spec.ts` and `product-cart.spec.ts`)
3. DONE (A06, A34: shared constants in `packages/personalizer/src/schema.ts` enforce `DEFAULT_TEXT_MAX_LENGTH = 20` identically in browser and server, `_data` <= 8 KB, <= 40 answers, and line metadata <= 12 KB; verified in `personalizer.test.ts` and `validate-personalisation.spec.ts`)
4. DONE (A28 to A32: `validatePersonaliserConfig` rejects unknown condition field references and cycles and returns topological dependency order; `validatePersonaliserData` evaluates conditions strictly from validated visible field values in dependency order; `count` accepts integers in range only; `choice`/`list` requires exact declared option match without contradictory tuple fallback; verified in `personalizer.test.ts`)
5. DONE (A14, A15, A17, A18: single strict runtime schema `validatePersonaliserConfig` shared by `tools/catalog/lib.mjs`, backend `personalizer-config.ts`, and browser `element.ts`/`preview.ts`; finite numeric bounds, known field types, `[a-z][a-z0-9_]{0,31}` ids, asset paths under image/font roots with no external URLs, `Map`/null-prototype maps keyed by field id, and `svgNum` + `escXml` for every number and string in SVG output; verified in `personalizer.test.ts` and `tools/catalog/test/validate.test.mjs`)
6. DONE (A35, A36: `computeConfigFingerprint` computes the first 16 lowercase hex chars of synchronous SHA-256 over canonical JSON of the whole resolved config including fields, stage, layouts, variants, fonts, template handle, and template version; verified bit-exact against `node:crypto` in `personalizer.test.ts` and live API in `product-cart.spec.ts`)
7. DONE (A47: added `personalisation_snapshot` model + migration `Migration20261202183945` in `pod` module; adding a personalised line mints an immutable snapshot row with resolved config, canonical answers, template handle/version, variant id, and winning supply source and stores `_snapshot` on line metadata; editing a line creates a new snapshot row; verified in `validate-personalisation.spec.ts` and live Playwright edit test in `product-cart.spec.ts`)
8. DONE (A37, A44, A53: editing a line with a removed choice/list option leaves it unselected with an inline prompt instead of falling back to `options[0]`; `ProductPageClient` never falls back to `variants[0]` when a combination is missing; `resolveStageBaseImage` and `stage.variants` switch the live preview stage when the selected variant changes; verified in `personalizer.test.ts`)
9. DONE (A02, A08, A12: added `pod_upload` model + migration recording storage key, byte size, pixel size, content type, owner token, cart/order attachment, and created time; httpOnly `pod_upload_owner` cookie set on first upload; photo answers verify upload row existence and ownership by token or cart attachment; reads require owner token or 10-minute HMAC signed URL with `Cache-Control: no-store`; added `/admin/pod/uploads/:id/signed-url` for order/admin access; verified in `uploads/__tests__/route.spec.ts` and `validate-personalisation.spec.ts`)
10. DONE (A09, A10, A13: enforced 20 MB per file, 60 MP pixel limit, single file per request, 21 MB total request cap at both storefront proxy `/api/uploads` and backend middleware, at most 4 concurrent image decodes via `withDecodeSlot`, at most 20 uploads per owner token per hour, EXIF/metadata stripping and JPEG/PNG re-encode, and rejection of animated/multi-frame images via `sharp(..., { animated: true })`; verified in `uploads/__tests__/route.spec.ts`)
11. DONE (A33, A52: `validateAndSnapshotPersonalisation` enforces `field.minPx` against stored `PodUpload` pixel dimensions, blocking by default and setting `_low_resolution: true` with cart warning when `allowLowResolution: true`; verified in `validate-personalisation.spec.ts`)
12. DONE (A11: added scheduled job `apps/backend/src/jobs/cleanup-abandoned-uploads.ts` deleting unattached uploads older than 7 days from `Modules.FILE` and `pod_upload` and logging the count; verified in `uploads/__tests__/route.spec.ts`)
13. DONE (A19, A23: `buildSessionCookieOptions` sets `httpOnly: true`, `SameSite=Lax`, and `Secure` when not on localhost for both `pod_cart_id` and `pod_upload_owner`; backend 5xx errors never clear or replace the cart cookie and surface a retry `ErrorState` in `CartDrawer` and `/cart`; verified in `cart-and-cookies.test.ts`)
14. DONE (A21, A25, A26: added atomic batch route `POST /store/pod/carts/:id/items` executing all-or-nothing validation and one `addToCartWorkflow` call; capped batches at 12 lines and quantity at 50 per line; replaced request body type assertions with strict runtime schema validators across cart, upload, and newsletter routes; verified in `cart-routes.spec.ts`, `cart-and-cookies.test.ts`, and `product-cart.spec.ts`)
15. DONE (A22: `createCartMutationSerializer` in `CartContext.tsx` serialises cart mutations per browser via an in-process promise queue and Web Locks so parallel first-time adds share one cart; verified in `cart-and-cookies.test.ts`)
16. DONE (A43: `computeAuthoritativeCartTotals` and `GET/POST /store/pod/carts/:id` compute subtotal, shipping estimate, currency-matched free-shipping threshold, and total estimate on the backend from the Medusa cart; `CartSummary` and `enrichCart` render backend totals directly; verified in `cart-routes.spec.ts`)
17. DONE (A38 to A42, A45: `delivery-estimate.ts` skips weekends and `data/site.json` `nonWorkingDays`, computes dates in the supplier ship-from timezone with `cutoff_hour` from `data/shipping.json`, finds the exact last order-by day whose latest arrival is at least one day before the holiday, returns `null` for unsupported routes with UI copy "Delivery time is confirmed at checkout.", rejects `min > max` in both runtime and `tools/catalog/validate.mjs`, and derives destination country from the region's country list and shopper choice rather than currency; verified in `delivery-estimate.spec.ts` and `cart-routes.spec.ts`)
18. DONE (B03: integrated live preview via `<PersonalizerElement integrated>` makes the main gallery image the live preview with one continuous buying column beside it showing title, price + "Personalisation included", options, personalisation fields, quantity + Add to cart, returns/help, and delivery with no duplicated second image; on phones the preview stays pinned in compact height at top while editing; verified in `product-cart.spec.ts` and refreshed screenshots)
19. DONE (B05: required text fields start empty, sample values render only as placeholders and translucent ghost text `[data-ghost="true"]` until typed, "All details added" appears only after every required answer is supplied, and Playwright proves a fresh page cannot add to cart without typing; verified in `product-cart.spec.ts`)
20. DONE (B04: sticky buy bar appears only after the main CTA scrolls above the viewport, respects `env(safe-area-inset-bottom)`, hides whenever a form field is focused, and reads "Personalise" to scroll and focus the first missing field while incomplete; verified in `product-cart.spec.ts`)
21. DONE (B06: added "Check spelling, dates and photo placement. We print exactly what you see." directly above Add to cart on personalised products; cart drawer and `/cart` render the live preview SVG and plain-word answers; verified in `product-cart.spec.ts`)
22. DONE (B07, B09: `DeliveryEstimateCard` leads with one line combining arrival window, ship-from, and backend shipping price while production and dispatch dates sit behind a "Delivery details" disclosure; size/option buttons show per-option prices whenever prices differ; verified in `product-cart.spec.ts` and screenshots)
23. DONE (B01: marked `pine-ridge-classic` in `data/designs/apparel.json` with `"demo": true`, added `demo` column/index/filter gated behind `DEMO_CATALOG=1` in dev env files, and rendered a "Sample design" label on demo product cards and PDPs; verified by live catalog import, search reindex, and `product-cart.spec.ts`)
24. DONE (B08: no fake reviews or badges; added `/contact` help page stub linked via "Need help?" and rendered the placeholder returns statement from `data/site.json` next to the buy button; verified in `product-cart.spec.ts`)

## Gate output (last 30 lines)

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

GATE: PASS
```

## Could not verify / notes

- Live browser upload on a storefront product page was not exercised in Playwright because none of the 37 Keepsake designs currently configure a `type: "photo"` field; full upload creation, owner-cookie / 10-minute signed-URL authorization, `Cache-Control: no-store`, 60 MP & animated-WebP rejection, 20/hour rate limit, `minPx` blocking vs `low_resolution` warning, and 7-day abandoned upload cleanup are verified by backend Vitest tests (`apps/backend/src/api/store/pod/uploads/__tests__/route.spec.ts` and `apps/backend/src/workflows/hooks/__tests__/validate-personalisation.spec.ts`).
- Refreshed all six screenshots in `docs/screens/T04/`: `product-personalised-390.png`, `product-personalised-1280.png`, `product-apparel-390.png`, `product-apparel-1280.png`, `cart-390.png`, `cart-1280.png`.
