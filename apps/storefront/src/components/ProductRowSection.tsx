import { cookies } from "next/headers"
import type { ReactNode } from "react"
import { COUNTRY_COOKIE_NAME } from "@/lib/cookie-options"
import {
  type SearchProductHit,
  type SearchQueryInput,
  searchCatalog,
  slimSearchHitForCard,
} from "@/lib/search"
import { getCatalogSiteData, getFreeShippingThresholdUsd } from "@/lib/site-data"
import { ProductCard } from "@/ui/ProductCard"
import styles from "./ProductRowSection.module.css"

/** Shopper's country from the cookie the rest of the store uses; US when unset. */
export async function readShopperCountry(): Promise<string> {
  try {
    const store = await cookies()
    return store.get(COUNTRY_COOKIE_NAME)?.value?.trim() || "US"
  } catch {
    return "US"
  }
}

/**
 * Cached catalogue search (same helper and cache as listings) for a short product row.
 * Products in `excludeIds` are dropped. Errors and empty results return an empty list,
 * so the row is simply absent rather than broken.
 */
export async function fetchRowHits(
  query: SearchQueryInput,
  options: { limit: number; excludeIds?: ReadonlySet<string> }
): Promise<SearchProductHit[]> {
  const res = await searchCatalog({ ...query, limit: Math.min(100, Math.max(options.limit * 2, 10)) })
  if (!res.ok) return []
  const exclude = options.excludeIds ?? new Set<string>()
  return res.data.hits.filter((h) => !exclude.has(h.id)).slice(0, options.limit)
}

/** Best sellers first; falls back to the featured order when that sort has no data. */
export async function fetchBestsellerHits(
  limit: number,
  country: string,
  excludeIds?: ReadonlySet<string>
): Promise<SearchProductHit[]> {
  const best = await fetchRowHits({ sort: "best_selling", country }, { limit, excludeIds })
  if (best.length > 0) return best
  return fetchRowHits({ country }, { limit, excludeIds })
}

/**
 * A titled row of product cards: 2 columns on phones, 5 from 990px (house rule).
 * Renders nothing for zero products.
 */
export function ProductRowSection({
  title,
  headingId,
  hits,
  testId,
  action,
}: {
  title: string
  headingId: string
  hits: SearchProductHit[]
  testId?: string
  action?: ReactNode
}) {
  if (hits.length === 0) return null
  const { personalisedTypes } = getCatalogSiteData()
  const freeShippingThreshold = getFreeShippingThresholdUsd()
  const hasRatings = hits.some(
    (p) => (p.rating_count ?? p.review_count ?? 0) > 0 && (p.rating_avg ?? p.rating ?? 0) > 0
  )
  return (
    <section className={styles.section} aria-labelledby={headingId} data-testid={testId}>
      <div className={styles.head}>
        <h2 id={headingId} className={styles.heading}>
          {title}
        </h2>
        {action}
      </div>
      <div className={styles.grid}>
        {hits.map((hit) => {
          const product = slimSearchHitForCard(hit)
          return (
            <ProductCard
              key={hit.id}
              product={product}
              reserveRatingSlot={hasRatings}
              freeShippingThreshold={freeShippingThreshold}
              isPersonalised={hit.is_personalised ?? Boolean(personalisedTypes[hit.product_type])}
            />
          )
        })}
      </div>
    </section>
  )
}
