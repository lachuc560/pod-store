import type { Metadata } from "next"
import { cookies } from "next/headers"
import { ListingProductGrid } from "@/components/ListingProductGrid"
import { ListingView, type SubTypeChip } from "@/components/ListingView"
import { COUNTRY_COOKIE_NAME } from "@/lib/cookie-options"
import {
  formatFacetLabel,
  hasActiveFiltersOrSort,
  parseListingFilters,
  type RawSearchParams,
} from "@/lib/filters"
import { truncateQueryForDisplay } from "@/lib/query-display"
import { fetchActivePromo, searchCatalog } from "@/lib/search"
import { getCatalogSiteData, getFreeShippingThresholdUsd } from "@/lib/site-data"

export const dynamic = "force-dynamic"

interface SearchPageProps {
  searchParams: Promise<RawSearchParams>
}

export async function generateMetadata({ searchParams }: SearchPageProps): Promise<Metadata> {
  const sp = await searchParams
  const filters = parseListingFilters(sp)
  const noindex = hasActiveFiltersOrSort(filters) || Boolean(filters.q)
  const title = filters.q ? `Search: ${filters.q}` : "Search Catalog"

  return {
    title,
    description: filters.q
      ? `Search results for "${filters.q}" across personalized gifts, apparel, and home decor.`
      : "Search and filter personalized gifts, printed apparel, and custom home decor.",
    alternates: { canonical: "/search" },
    robots: noindex ? { index: false, follow: true } : undefined,
  }
}

export default async function SearchPage({ searchParams }: SearchPageProps) {
  const sp = await searchParams
  const filters = parseListingFilters(sp)
  const { personalisedTypes, trending, site } = getCatalogSiteData()
  const freeShippingThreshold = getFreeShippingThresholdUsd()
  const cookieStore = await cookies()
  const country = cookieStore.get(COUNTRY_COOKIE_NAME)?.value || "US"
  const occasionThumbnails: Record<string, string> = {}
  for (const t of site.topics) {
    occasionThumbnails[t.slug] = t.image
  }

  const [searchResult, promoResult] = await Promise.all([
    searchCatalog({
      q: filters.q,
      type: filters.type,
      recipient: filters.recipient,
      occasion: filters.occasion,
      interest: filters.interest,
      style: filters.style,
      colour: filters.colour,
      ship_from: filters.ship_from,
      price: filters.price,
      sort: filters.sort,
      page: filters.page,
      limit: filters.limit,
      country,
    }),
    fetchActivePromo(),
  ])

  const popularProducts =
    searchResult.ok && searchResult.data.hits.length === 0
      ? await searchCatalog({ limit: 6, sort: "best_selling", country }).then((res) =>
          res.ok ? res.data.hits.slice(0, 6) : []
        )
      : []

  const typeCounts = searchResult.ok ? searchResult.data.facets.product_type || {} : {}
  const totalTypesCount = Object.values(typeCounts).reduce((a, b) => a + b, 0)
  const hitsForThumbs = searchResult.ok ? searchResult.data.hits : []
  const subTypeChips: SubTypeChip[] =
    totalTypesCount > 0
      ? [
          {
            label: "All types",
            href: "/search",
            count: totalTypesCount,
            selected: filters.type.length === 0,
          },
          ...Object.entries(typeCounts)
            .filter(([, count]) => count > 0)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 8)
            .map(([productType, count]) => ({
              label: formatFacetLabel(productType),
              href: `/shop/${productType}`,
              count,
              image:
                hitsForThumbs.find((h) => h.product_type === productType && h.thumbnail)
                  ?.thumbnail ?? null,
            })),
        ]
      : []

  // Long queries are echoed shortened; the full text stays in the URL, the search box and the
  // heading's title attribute (set by ListingView).
  const shownQuery = truncateQueryForDisplay(filters.q)
  const heading = filters.q ? `Results for "${shownQuery}"` : "Browse all gifts"
  const intro = filters.q
    ? `Refine results for "${shownQuery}" by product type, recipient, occasion, shipping origin, or price.`
    : "Filter the full catalog by product type, recipient, occasion, style, or price."

  return (
    <ListingView
      basePath="/search"
      title={heading}
      intro={intro}
      breadcrumbs={[{ label: "Home", href: "/" }, { label: "Search" }]}
      subTypeChips={subTypeChips}
      filters={filters}
      searchResult={searchResult}
      personalisedTypes={personalisedTypes}
      trendingTerms={trending.terms}
      popularProducts={popularProducts}
      freeShippingThreshold={freeShippingThreshold}
      occasionThumbnails={occasionThumbnails}
      activePromo={
        promoResult.active && promoResult.promo
          ? { code: promoResult.promo.code, text: promoResult.promo.text }
          : null
      }
      productGridSlot={
        searchResult.ok ? (
          <ListingProductGrid
            hits={searchResult.data.hits}
            personalisedTypes={personalisedTypes}
            freeShippingThreshold={freeShippingThreshold}
          />
        ) : null
      }
      popularGridSlot={
        popularProducts.length > 0 ? (
          <ListingProductGrid
            hits={popularProducts}
            personalisedTypes={personalisedTypes}
            freeShippingThreshold={freeShippingThreshold}
            popular
          />
        ) : null
      }
    />
  )
}
