import type { SearchProductHit } from "@/lib/search"
import { ProductCard } from "@/ui/ProductCard"
import styles from "./ProductBelowFold.module.css"
import { RelatedCarouselShell } from "./RelatedCarouselShell"

export interface RelatedCarouselProps {
  products: SearchProductHit[]
  freeShippingThreshold?: number | null
  personalisedTypes: Record<string, boolean>
}

/** Cards visible per row from 990px; phones show two per view in a horizontal scroll row. */
export const RELATED_CARDS_PER_ROW = 5

/**
 * Server Component rendering related products with the shared ProductCard, the same card the
 * listing grid uses (stars, savings, swatches, delivery line). One scroll-snap row: two cards
 * per view on phones, five per view from 990px with previous/next paging.
 */
export function RelatedCarousel({
  products,
  freeShippingThreshold = null,
  personalisedTypes,
}: RelatedCarouselProps) {
  if (products.length === 0) return null

  const hasAnyRated = products.some(
    (h) => (h.rating_count ?? h.review_count ?? 0) > 0 && (h.rating_avg ?? h.rating ?? 0) > 0
  )
  const pageCount = Math.ceil(products.length / RELATED_CARDS_PER_ROW)

  return (
    <RelatedCarouselShell
      pageCount={pageCount}
      classes={{
        carouselSection: styles.carouselSection,
        carouselHeader: styles.carouselHeader,
        sectionHeading: styles.sectionHeading,
        carouselControls: styles.carouselControls,
        carouselCounter: styles.carouselCounter,
        carouselNavBtn: styles.carouselNavBtn,
        carouselTrack: styles.carouselTrack,
      }}
    >
      {products.map((hit) => (
        <div key={hit.id} className={styles.carouselItem}>
          <ProductCard
            product={hit}
            reserveRatingSlot={hasAnyRated}
            freeShippingThreshold={freeShippingThreshold}
            isPersonalised={hit.is_personalised ?? Boolean(personalisedTypes[hit.product_type])}
          />
        </div>
      ))}
    </RelatedCarouselShell>
  )
}
