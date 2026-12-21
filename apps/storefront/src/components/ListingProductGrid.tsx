import type { SearchProductHit } from "@/lib/search"
import { ProductCard } from "@/ui/ProductCard"
import styles from "./ListingView.module.css"

export function ListingProductGrid({
  hits,
  personalisedTypes,
  freeShippingThreshold = null,
  popular = false,
}: {
  hits: SearchProductHit[]
  personalisedTypes: Record<string, boolean>
  freeShippingThreshold?: number | null
  popular?: boolean
}) {
  if (hits.length === 0) return null
  const hasAnyRated = hits.some(
    (h) => (h.rating_count ?? h.review_count ?? 0) > 0 && (h.rating_avg ?? h.rating ?? 0) > 0
  )

  return (
    <div className={popular ? styles.popularGrid : styles.productGrid}>
      {hits.map((product, idx) => (
        <ProductCard
          key={product.id}
          product={product}
          priorityImage={!popular && idx === 0}
          reserveRatingSlot={hasAnyRated}
          freeShippingThreshold={freeShippingThreshold}
          isPersonalised={
            product.is_personalised ?? Boolean(personalisedTypes[product.product_type])
          }
        />
      ))}
    </div>
  )
}
