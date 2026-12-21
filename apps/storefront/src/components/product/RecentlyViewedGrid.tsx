"use client"

import type { SearchProductHit } from "@/lib/search"
import { ProductCard } from "@/ui/ProductCard"
import styles from "./ProductBelowFold.module.css"

export interface RecentlyViewedGridProps {
  items: SearchProductHit[]
  freeShippingThreshold?: number | null
  personalisedTypes: Record<string, boolean>
}

export function RecentlyViewedGrid({
  items,
  freeShippingThreshold = null,
  personalisedTypes,
}: RecentlyViewedGridProps) {
  if (items.length === 0) return null

  const hasRatings = items.some(
    (h) => (h.rating_count ?? h.review_count ?? 0) > 0 && (h.rating_avg ?? h.rating ?? 0) > 0
  )

  return (
    <section
      className={styles.recentSection}
      aria-labelledby="recently-viewed-heading"
      data-testid="recently-viewed"
    >
      <h2 id="recently-viewed-heading" className={styles.sectionHeading}>
        Recently viewed
      </h2>
      <div className={styles.recentGrid}>
        {items.map((hit) => (
          <ProductCard
            key={hit.id}
            product={hit}
            reserveRatingSlot={hasRatings}
            freeShippingThreshold={freeShippingThreshold}
            isPersonalised={Boolean(personalisedTypes[hit.product_type])}
          />
        ))}
      </div>
    </section>
  )
}
