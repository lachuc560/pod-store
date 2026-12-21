import type { Metadata } from "next"
import {
  fetchBestsellerHits,
  fetchRowHits,
  ProductRowSection,
} from "@/components/ProductRowSection"
import { getServerCart } from "@/lib/cart-server"
import { formatDateRange } from "@/lib/dates"
import { resolveSiteTrustItems } from "@/lib/mega-menu"
import type { SearchProductHit } from "@/lib/search"
import { getCatalogSiteData } from "@/lib/site-data"
import { CartPageClient } from "./CartPageClient"

export const metadata: Metadata = {
  title: "Shopping cart",
  robots: { index: false, follow: false },
}

const GIFT_ROW_SIZE = 5

/**
 * Arrival estimate per product in the cart, from the same cached catalogue search the
 * listings use (the delivery estimate on each hit). Products not found are left out:
 * no estimate is shown rather than a guessed one.
 */
function buildArrivalLabels(
  productIds: ReadonlySet<string>,
  hits: SearchProductHit[]
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const hit of hits) {
    if (!productIds.has(hit.id) || out[hit.id]) continue
    const range = formatDateRange(
      hit.delivery_estimate?.arrival_dates?.start,
      hit.delivery_estimate?.arrival_dates?.end
    )
    if (range) out[hit.id] = `Arrives ${range} with standard shipping`
  }
  return out
}

export default async function CartPage() {
  const { cart, error } = await getServerCart()
  const { site } = getCatalogSiteData()
  const trustItems = resolveSiteTrustItems(site).map(({ icon, lead, detail }) => ({
    icon,
    lead,
    detail,
  }))

  const items = cart?.items ?? []
  const country = cart?.country || "US"
  const productIds = new Set(items.map((i) => i.product_id))

  let arrivalLabels: Record<string, string> = {}
  let giftHits: SearchProductHit[] = []

  if (items.length > 0) {
    // One cached catalogue page for the shopper's country (the catalogue is small; the
    // backend caps a page at 100). Product type, occasions and the delivery estimate of
    // each cart product come from here, never from the line title.
    const catalogue = await fetchRowHits({ country }, { limit: 100 })
    const inCartHits = catalogue.filter((h) => productIds.has(h.id))
    arrivalLabels = buildArrivalLabels(productIds, inCartHits)

    // Complete the gift: shares an occasion or recipient with the cart, a different kind of
    // product first, then the same kind.
    const occasions = new Set(inCartHits.flatMap((h) => h.occasion ?? []))
    const recipients = new Set(inCartHits.flatMap((h) => h.recipient ?? []))
    const cartTypes = new Set(inCartHits.map((h) => h.product_type))
    const related = catalogue.filter(
      (h) =>
        !productIds.has(h.id) &&
        ((h.occasion ?? []).some((o) => occasions.has(o)) ||
          (h.recipient ?? []).some((r) => recipients.has(r)))
    )
    giftHits = [
      ...related.filter((h) => !cartTypes.has(h.product_type)),
      ...related.filter((h) => cartTypes.has(h.product_type)),
    ].slice(0, GIFT_ROW_SIZE)
    if (giftHits.length < GIFT_ROW_SIZE) {
      const seen = new Set([...productIds, ...giftHits.map((h) => h.id)])
      const fill = await fetchBestsellerHits(GIFT_ROW_SIZE - giftHits.length, country, seen)
      giftHits = [...giftHits, ...fill]
    }
  }

  return (
    <CartPageClient
      initialCart={cart}
      initialError={error}
      arrivalLabels={arrivalLabels}
      trustItems={trustItems}
      giftRow={
        <ProductRowSection
          title="Complete the gift"
          headingId="cart-gift-row-heading"
          hits={giftHits}
          testId="cart-gift-row"
        />
      }
    />
  )
}
