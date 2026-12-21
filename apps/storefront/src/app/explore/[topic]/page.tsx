import type { Metadata } from "next"
import { cookies } from "next/headers"
import { JsonLd } from "@/components/JsonLd"
import { ListingProductGrid } from "@/components/ListingProductGrid"
import { ListingView, type SubTypeChip } from "@/components/ListingView"
import { COUNTRY_COOKIE_NAME } from "@/lib/cookie-options"
import {
  formatFacetLabel,
  hasActiveFiltersOrSort,
  type MultiFilterKey,
  parseListingFilters,
  type RawSearchParams,
} from "@/lib/filters"
import { buildBreadcrumbListJsonLd } from "@/lib/jsonld"
import { fetchActivePromo, getStoreOrigin, searchCatalog } from "@/lib/search"
import {
  getCatalogSiteData,
  getFreeShippingThresholdUsd,
  resolveExploreTopic,
} from "@/lib/site-data"
import { buildRelatedThemeLinks, buildThemeIntro, pickThemeLeadImage } from "./theme-header"

export const dynamic = "force-dynamic"
export const fetchCache = "default-cache"

interface ExplorePageProps {
  params: Promise<{ topic: string }>
  searchParams: Promise<RawSearchParams>
}

export async function generateMetadata({
  params,
  searchParams,
}: ExplorePageProps): Promise<Metadata> {
  const { topic } = await params
  const sp = await searchParams
  const resolved = resolveExploreTopic(topic)
  const label = formatFacetLabel(resolved.value)
  const filters = parseListingFilters(sp)
  const noindex = hasActiveFiltersOrSort(filters)

  return {
    title: `${label} Gifts`,
    description: `Explore personalized keepsakes, apparel, and home decor curated for ${label.toLowerCase()}.`,
    alternates: { canonical: `/explore/${encodeURIComponent(resolved.value)}` },
    robots: noindex ? { index: false, follow: true } : undefined,
  }
}

export default async function ExploreTopicPage({ params, searchParams }: ExplorePageProps) {
  const { topic } = await params
  const sp = await searchParams
  const resolved = resolveExploreTopic(topic)
  const filters = parseListingFilters(sp)
  const { personalisedTypes, trending, site, facets: facetConfig } = getCatalogSiteData()
  const freeShippingThreshold = getFreeShippingThresholdUsd()
  const cookieStore = await cookies()
  const country = cookieStore.get(COUNTRY_COOKIE_NAME)?.value || "US"
  const occasionThumbnails: Record<string, string> = {}
  for (const t of site.topics) {
    occasionThumbnails[t.slug] = t.image
  }

  const label = formatFacetLabel(resolved.value)
  const basePath = `/explore/${encodeURIComponent(resolved.value)}`
  const lockedFacetKeys: MultiFilterKey[] = resolved.facetKey ? [resolved.facetKey] : []

  const [searchResult, promoResult] = await Promise.all([
    searchCatalog({
      q: resolved.facetKey ? undefined : resolved.value,
      type: filters.type,
      recipient: resolved.facetKey === "recipient" ? [resolved.value] : filters.recipient,
      occasion: resolved.facetKey === "occasion" ? [resolved.value] : filters.occasion,
      interest: resolved.facetKey === "interest" ? [resolved.value] : filters.interest,
      style: resolved.facetKey === "style" ? [resolved.value] : filters.style,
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
            href: basePath,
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

  const themeIntro = searchResult.ok
    ? buildThemeIntro(label, searchResult.data.total, typeCounts)
    : ""
  const leadImage = searchResult.ok ? pickThemeLeadImage(searchResult.data.hits) : null
  const relatedLinks = searchResult.ok
    ? buildRelatedThemeLinks(searchResult.data.facets, resolved.value, {
        recipient: facetConfig.recipient,
        occasion: facetConfig.occasion,
      })
    : []

  const breadcrumbs = [
    { label: "Home", href: "/" },
    { label: "Explore", href: "/search" },
    { label: `${label} Gifts` },
  ]

  return (
    <>
      <JsonLd data={buildBreadcrumbListJsonLd(breadcrumbs, getStoreOrigin(), basePath)} />
      <ListingView
        basePath={basePath}
        title={`${label} Gifts`}
        intro={themeIntro}
        leadImage={leadImage}
        relatedLinks={relatedLinks}
        breadcrumbs={breadcrumbs}
        subTypeChips={subTypeChips}
        filters={filters}
        lockedFacetKeys={lockedFacetKeys}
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
    </>
  )
}
