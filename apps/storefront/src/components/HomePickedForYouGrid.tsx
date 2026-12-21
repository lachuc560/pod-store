"use client"

import type { SearchProductHit } from "@/lib/search"
import { ProductCard } from "@/ui/ProductCard"
import styles from "@/app/page.module.css"

export interface HomePickedForYouGridProps {
  items: SearchProductHit[]
  freeShippingThreshold: number | null
  personalisedTypes: Record<string, boolean>
}

export function HomePickedForYouGrid({
  items,
  freeShippingThreshold,
  personalisedTypes,
}: HomePickedForYouGridProps) {
  const hasRatings = items.some(
    (p) => (p.rating_count ?? p.review_count ?? 0) > 0 && (p.rating_avg ?? p.rating ?? 0) > 0
  )

  return (
    <section
      className={styles.section}
      aria-labelledby="picked-for-you-heading"
      data-testid="home-picked-for-you"
    >
      <div className={styles.sectionHeader}>
        <div className={styles.sectionTitleGroup}>
          <h2 id="picked-for-you-heading" className={styles.sectionTitle}>
            Picked for you
          </h2>
          <p className={styles.sectionSub}>
            Items you looked at recently so you can jump right back in.
          </p>
        </div>
      </div>
      <div className={styles.productGrid}>
        {items.map((product) => (
          <ProductCard
            key={product.id}
            product={product}
            reserveRatingSlot={hasRatings}
            freeShippingThreshold={freeShippingThreshold}
            isPersonalised={
              product.is_personalised ?? Boolean(personalisedTypes[product.product_type])
            }
          />
        ))}
      </div>
    </section>
  )
}
