# T04 Report: product page, personaliser, cart

1. DONE (`packages/personalizer`: framework-free TypeScript web component `<pod-personalizer>` with live SVG preview, validation, `change` event `{ valid, data, fingerprint }`, all field types including text, photo, choice, list, count, conditional `when` fields, per-count `stage.layouts`, in-browser `cutBackground` removal, CSS reading `@pod-store/tokens`, and 9 passing Vitest unit tests)
2. DONE (Photo uploads: `POST /store/pod/uploads` and `GET /store/pod/uploads/:id` with 20 MB limit, MIME and `sharp` decode/re-encode stripping EXIF, 192-bit random key stored via Medusa `Modules.FILE` local provider, storefront `/api/uploads` proxy, personaliser sends upload id only and rejects `data:` URLs; verified by backend unit tests)
3. DONE (Product page `/[slug]-p[id]`: server-rendered with gallery thumbnails/swipe/zoom, title, conditional rating, price, option button groups with selected/sold-out states, size chart dialog when present, inline `<pod-personalizer>` with sticky preview beside form from 990px, quantity, Add to cart, delivery estimate, "Same design on" siblings, Materials/Care/Production details accordion, order FAQs from `data/site.json`, and related products from search API; added one original ready plain apparel design `pine-ridge-classic` on hoodie + sweatshirt so plain apparel and siblings render live)
4. DONE (Delivery estimate: server-computed in `apps/backend/src/lib/delivery-estimate.ts` from winning supply source's production days and ship-from plus `data/shipping.json` transit table and `data/site.json` holidays; displays Made to order, Shipped, Arrives date windows and next holiday order-by date)
5. DONE (Cart: Medusa cart stored lazily in `pod_cart_id` HttpOnly cookie, line metadata carries `_template`, `_data`, `_config`; backend workflow hooks on `addToCartWorkflow`, `createCartWorkflow`, and `updateLineItemInCartWorkflow` reject missing/invalid/stale-fingerprint personalised lines with HTTP 400; cart drawer and `/cart` page render personalised SVG preview thumbnails, plain-word answers, Edit modal reopening `<pod-personalizer>` with saved answers, quantity stepper, remove with Undo, subtotal, shipping estimate, and free-shipping progress bar gated on `data/site.json`)
6. DONE (Group order: apparel product pages provide "Add another size" rows with custom Listbox size/colour pickers and quantity steppers that add all rows to the cart in one action)
7. DONE (Sticky buy bar on phones: solid `var(--color-surface-page)` background, displayed via `IntersectionObserver` below 990px when the main `add-to-cart` button scrolls out of view)
8. DONE (Playwright: 16/16 tests pass across 390px and 1280px covering plain apparel, max-length personalised product, API rejection with missing data and bad fingerprint, editing a personalised line, group order of three sizes, sticky buy bar, and measured `getBBox()` print-area containment across all 11 personalised templates; 6 screenshots saved in `docs/screens/T04/`)

## Gate output (last 30 lines)

```text
PASS  typecheck
PASS  tests
PASS  build
PASS  apps/backend has typecheck, test, build scripts
PASS  apps/storefront has typecheck, test, build scripts
PASS  compose config
PASS  dev-up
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

- Live browser upload + in-browser background removal on a real photo template product was not exercised in Playwright because none of the 37 Keepsake designs currently configure a `type: "photo"` field; both `cutBackground` and the backend `POST/GET /store/pod/uploads` re-encode and Medusa `Modules.FILE` storage path are verified by unit tests (`packages/personalizer/src/personalizer.test.ts` and `apps/backend/src/api/store/pod/uploads/__tests__/route.spec.ts`).
- `data/shipping.json`, `data/site.json` (`freeShippingThreshold`, `holidays`, policy `orderFaqs`), and the sample supplier CSVs remain marked `"placeholder": true` until the store owner confirms final carrier transit tables, shipping rates, and policy wording.
- Screenshots saved in `docs/screens/T04/`: `product-personalised-390.png`, `product-personalised-1280.png`, `product-apparel-390.png`, `product-apparel-1280.png`, `cart-390.png`, `cart-1280.png`.
