import type { Metadata } from "next"
import { cookies } from "next/headers"
import { notFound, permanentRedirect } from "next/navigation"
import { preload } from "react-dom"
import { JsonLd } from "@/components/JsonLd"
import { ListingProductGrid } from "@/components/ListingProductGrid"
import { ListingView, type SubTypeChip } from "@/components/ListingView"
import { COUNTRY_COOKIE_NAME } from "@/lib/cookie-options"
import {
  hasActiveFiltersOrSort,
  type MultiFilterKey,
  parseListingFilters,
  type RawSearchParams,
} from "@/lib/filters"
import { buildBreadcrumbListJsonLd } from "@/lib/jsonld"
import { warmLocalImageAvif } from "@/lib/image-cache"
import {
  fetchActivePromo,
  fetchAllPublishedCatalogHits,
  getStoreOrigin,
  searchCatalog,
} from "@/lib/search"
import {
  getCatalogSiteData,
  getFreeShippingThresholdUsd,
  resolveCategoryBySlug,
} from "@/lib/site-data"

export const dynamic = "force-dynamic"
export const fetchCache = "default-cache"

interface ShopPageProps {
  params: Promise<{ type: string }>
  searchParams: Promise<RawSearchParams>
}

export async function generateMetadata({
  params,
  searchParams,
}: ShopPageProps): Promise<Metadata> {
  const { type } = await params
  const sp = await searchParams
  const resolved = resolveCategoryBySlug(type)
  if (!resolved) {
    return { title: "Category not found" }
  }

  const filters = parseListingFilters(sp)
  const noindex = hasActiveFiltersOrSort(filters)
  const title = resolved.kind === "type" ? resolved.type.name : resolved.group.name
  const canonical =
    resolved.kind === "type" ? `/shop/${resolved.type.type}` : `/shop/${resolved.group.slug}`

  return {
    title,
    description:
      resolved.kind === "type"
        ? `Shop custom ${resolved.type.name.toLowerCase()} printed to order. ${resolved.group.description}`
        : resolved.group.description,
    alternates: { canonical },
    robots: noindex ? { index: false, follow: true } : undefined,
  }
}

export default async function ShopCategoryPage({ params, searchParams }: ShopPageProps) {
  const { type } = await params
  const sp = await searchParams
  const resolved = resolveCategoryBySlug(type)
  if (!resolved) {
    notFound()
  }

  const canonicalSlug = resolved.kind === "type" ? resolved.type.type : resolved.group.slug
  if (type !== canonicalSlug) {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(sp)) {
      if (Array.isArray(v)) {
        for (const item of v) qs.append(k, item)
      } else if (typeof v === "string") {
        qs.set(k, v)
      }
    }
    const suffix = qs.toString()
    permanentRedirect(suffix ? `/shop/${canonicalSlug}?${suffix}` : `/shop/${canonicalSlug}`)
  }

  const filters = parseListingFilters(sp)
  const { personalisedTypes, trending, site } = getCatalogSiteData()
  const freeShippingThreshold = getFreeShippingThresholdUsd()
  const cookieStore = await cookies()
  const country = cookieStore.get(COUNTRY_COOKIE_NAME)?.value || "US"
  const occasionThumbnails: Record<string, string> = {}
  for (const topic of site.topics) {
    occasionThumbnails[topic.slug] = topic.image
  }

  const isSpecificType = resolved.kind === "type"
  const basePath = isSpecificType ? `/shop/${resolved.type.type}` : `/shop/${resolved.group.slug}`
  const queryTypes = isSpecificType
    ? [resolved.type.type]
    : filters.type.length > 0
      ? filters.type
      : resolved.group.types.map((t) => t.type)

  const [searchResult, allHits, promoResult] = await Promise.all([
    searchCatalog({
      type: queryTypes,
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
    fetchAllPublishedCatalogHits(),
    fetchActivePromo(),
  ])

  const popularProducts =
    searchResult.ok && searchResult.data.hits.length === 0
      ? await searchCatalog({ limit: 6, sort: "best_selling", country }).then((res) =>
          res.ok ? res.data.hits.slice(0, 6) : []
        )
      : []

  const lockedFacetKeys: MultiFilterKey[] = isSpecificType ? ["type"] : []

  const typeStats = new Map<string, { count: number; image: string | null }>()
  for (const hit of allHits) {
    const entry = typeStats.get(hit.product_type) || { count: 0, image: null }
    entry.count += 1
    if (!entry.image && hit.thumbnail) entry.image = hit.thumbnail
    typeStats.set(hit.product_type, entry)
  }

  const groupTotalCount = resolved.group.types.reduce(
    (sum, item) => sum + (typeStats.get(item.type)?.count ?? 0),
    0
  )

  const subTypeChips: SubTypeChip[] = [
    {
      label: "All types",
      href: `/shop/${resolved.group.slug}`,
      count: groupTotalCount,
      selected: !isSpecificType,
    },
    ...resolved.group.types
      .map((item) => {
        const st = typeStats.get(item.type)
        return {
          label: item.name,
          href: `/shop/${item.type}`,
          count: st?.count ?? 0,
          image: st?.image ?? null,
          selected: isSpecificType && resolved.type.type === item.type,
        }
      })
      .filter((chip) => chip.count > 0 || chip.selected),
  ]

  const breadcrumbs = isSpecificType
    ? [
        { label: "Home", href: "/" },
        { label: resolved.group.name, href: `/shop/${resolved.group.slug}` },
        { label: resolved.type.name },
      ]
    : [{ label: "Home", href: "/" }, { label: resolved.group.name }]

  const firstThumb = searchResult.ok ? searchResult.data.hits[0]?.thumbnail : null
  if (firstThumb && /^\/img\/.+\.(?:jpe?g|png|webp)$/i.test(firstThumb) && !firstThumb.includes("?")) {
    preload(`${firstThumb}?w=320`, { as: "image", fetchPriority: "high" })
    await warmLocalImageAvif(firstThumb, 320)
  }

  const slimFacets: Record<string, Record<string, number>> = {}
  if (searchResult.ok) {
    for (const [k, v] of Object.entries(searchResult.data.facets)) {
      if (k === "category_path") continue
      if (isSpecificType && k === "product_type") continue
      if (v && Object.keys(v).length > 0) {
        slimFacets[k] = v
      }
    }
  }

  const slimSearchResult = searchResult.ok
    ? {
        ok: true as const,
        data: {
          ...searchResult.data,
          facets: slimFacets,
          hits: searchResult.data.hits.map((h) => ({
            id: h.id,
            handle: h.handle,
            title: h.title,
            product_type: h.product_type,
            occasion: h.occasion,
            price_min: h.price_min,
            ...(typeof h.price_max === "number" ? { price_max: h.price_max } : {}),
            compare_at_price: h.compare_at_price,
            ...(h.delivery_estimate ? {} : { ship_from: h.ship_from }),
            thumbnail: h.thumbnail,
            ...(h.hover_image ? { hover_image: h.hover_image } : {}),
            ...(h.is_personalised ? { is_personalised: true } : {}),
            ...(h.colour_swatches?.length ? { colour_swatches: h.colour_swatches } : {}),
            ...(h.option_hint ? { option_hint: h.option_hint } : {}),
            ...(h.badge ? { badge: h.badge } : {}),
            ...(h.rating_count ? { rating_avg: h.rating_avg, rating_count: h.rating_count } : {}),
            ...(h.delivery_estimate
              ? {
                  delivery_estimate: {
                    arrival_dates: { end: h.delivery_estimate.arrival_dates.end },
                    next_holiday: h.delivery_estimate.next_holiday,
                  },
                }
              : {}),
            ...(h.demo ? { demo: true } : {}),
          })),
        },
      }
    : searchResult

  const neededPersonalisedTypes: Record<string, boolean> = isSpecificType
    ? { [resolved.type.type]: Boolean(personalisedTypes[resolved.type.type]) }
    : personalisedTypes
  const neededTrending =
    searchResult.ok && searchResult.data.hits.length === 0 ? trending.terms : []
  const neededOccasionThumbs: Record<string, string> = {}
  if (searchResult.ok) {
    const facetsOcc = Object.keys(searchResult.data.facets.occasion || {})
    for (const slug of facetsOcc) {
      const hasHitThumb = searchResult.data.hits.some(
        (h) => Array.isArray(h.occasion) && h.occasion.includes(slug) && h.thumbnail
      )
      if (!hasHitThumb && occasionThumbnails[slug]) {
        neededOccasionThumbs[slug] = occasionThumbnails[slug]
      }
    }
  }

  return (
    <>
      <JsonLd data={buildBreadcrumbListJsonLd(breadcrumbs, getStoreOrigin(), basePath)} />
      <ListingView
        basePath={basePath}
        title={isSpecificType ? resolved.type.name : resolved.group.name}
        intro={
          isSpecificType
            ? `Every design in our ${resolved.type.name.toLowerCase()} collection is printed to order from original artwork. Personalized pieces include a live preview so you can check exact spelling, dates, and lettering styles before adding to cart. Filter by occasion, recipient, style, or price to compare options with clear US delivery windows.`
            : `${resolved.group.description} Every piece is printed to order from original designs, with live personalization previews where available and clear production and shipping windows shown on every product page.`
        }
        breadcrumbs={breadcrumbs}
        subTypeChips={subTypeChips}
        activePromo={
          promoResult.active && promoResult.promo
            ? { code: promoResult.promo.code, text: promoResult.promo.text }
            : null
        }
        filters={filters}
        lockedFacetKeys={lockedFacetKeys}
        searchResult={slimSearchResult}
        personalisedTypes={neededPersonalisedTypes}
        trendingTerms={neededTrending}
        popularProducts={popularProducts}
        freeShippingThreshold={freeShippingThreshold}
        occasionThumbnails={neededOccasionThumbs}
        productGridSlot={
          slimSearchResult.ok ? (
            <ListingProductGrid
              hits={slimSearchResult.data.hits}
              personalisedTypes={neededPersonalisedTypes}
              freeShippingThreshold={freeShippingThreshold}
            />
          ) : null
        }
        popularGridSlot={
          popularProducts.length > 0 ? (
            <ListingProductGrid
              hits={popularProducts}
              personalisedTypes={neededPersonalisedTypes}
              freeShippingThreshold={freeShippingThreshold}
              popular
            />
          ) : null
        }
      />
    </>
  )
}
