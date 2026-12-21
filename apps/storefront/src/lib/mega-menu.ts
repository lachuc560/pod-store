import { formatFacetLabel, productHref } from "./filters"
import type { SearchProductHit } from "./search"
import type {
  CategoryGroup,
  CategoryMenuFacet,
  TopicTile,
  TrendingChip,
  TrendingData,
  TrustIconName,
  TrustItem,
  SiteData,
} from "./site-data"

export interface MegaMenuTypeItem {
  type: string
  name: string
  href: string
  count: number
}

export interface MegaMenuFacetItem {
  slug: string
  label: string
  href: string
  count: number
}

export interface MegaMenuFeaturedTile {
  id: string
  handle: string
  label: string
  href: string
  image: string
  price: number | null
}

export interface MegaMenuGroupData {
  name: string
  slug: string
  description: string
  allHref: string
  totalCount: number
  hasPanel: boolean
  productTypes: MegaMenuTypeItem[]
  secondaryHeading: string
  secondaryFacet: CategoryMenuFacet
  secondaryItems: MegaMenuFacetItem[]
  featured: MegaMenuFeaturedTile[]
}

export interface BuildMegaMenuOptions {
  includeDemoCatalog?: boolean
  maxFeatured?: number
  maxSecondaryItems?: number
}

export interface LiveTopicTile {
  slug: string
  label: string
  href: string
  image: string
  imageAlt: string
  count: number
}

export interface CreatePersonalisedTypeCard {
  type: string
  name: string
  groupName: string
  groupSlug: string
  href: string
  sampleProductHref: string | null
  startingPrice: number
  count: number
  image: string
  imageAlt: string
}

function getFacetValues(hit: SearchProductHit, facet: CategoryMenuFacet): string[] {
  const raw = hit[facet]
  return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string" && v.length > 0) : []
}

function hasValidImage(hit: SearchProductHit): boolean {
  return typeof hit.thumbnail === "string" && hit.thumbnail.trim().length > 0
}

/**
 * Pure builder for the desktop mega menu and phone drawer.
 * - Hides empty product types and zero-count secondary facet items.
 * - Marks groups with zero published products as `hasPanel: false`.
 * - Picks up to 2 featured tiles from published products of that group, never
 *   selecting `demo: true` products unless `includeDemoCatalog` is true.
 */
export function buildMegaMenuData(
  groups: CategoryGroup[],
  hits: SearchProductHit[],
  options: BuildMegaMenuOptions = {}
): MegaMenuGroupData[] {
  const includeDemoCatalog = Boolean(options.includeDemoCatalog)
  const maxFeatured = Math.min(2, Math.max(0, options.maxFeatured ?? 2))
  const maxSecondaryItems = Math.max(1, options.maxSecondaryItems ?? 8)

  return groups.map((group) => {
    const typeSlugs = new Set(group.types.map((t) => t.type.toLowerCase()))
    const groupHits = hits.filter((h) => typeSlugs.has((h.product_type || "").toLowerCase()))

    // Count products per product type and hide types with zero products
    const typeCounts = new Map<string, number>()
    for (const hit of groupHits) {
      const key = (hit.product_type || "").toLowerCase()
      typeCounts.set(key, (typeCounts.get(key) ?? 0) + 1)
    }

    const productTypes: MegaMenuTypeItem[] = group.types
      .map((t) => ({
        type: t.type,
        name: t.name,
        href: `/shop/${t.type}`,
        count: typeCounts.get(t.type.toLowerCase()) ?? 0,
      }))
      .filter((item) => item.count > 0)

    const secondaryFacet: CategoryMenuFacet = group.menu?.secondaryFacet ?? "occasion"
    const secondaryHeading =
      group.menu?.secondaryHeading ??
      (secondaryFacet === "recipient"
        ? "By recipient"
        : secondaryFacet === "occasion"
          ? "By occasion"
          : secondaryFacet === "interest"
            ? "By interest"
            : "By style")

    const facetCounts = new Map<string, number>()
    for (const hit of groupHits) {
      const vals = getFacetValues(hit, secondaryFacet)
      for (const val of vals) {
        const slug = val.trim().toLowerCase()
        if (!slug) continue
        facetCounts.set(slug, (facetCounts.get(slug) ?? 0) + 1)
      }
    }

    const secondaryItems: MegaMenuFacetItem[] = [...facetCounts.entries()]
      .filter(([, count]) => count > 0)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, maxSecondaryItems)
      .map(([slug, count]) => ({
        slug,
        label: formatFacetLabel(slug),
        href: `/shop/${group.slug}?${encodeURIComponent(secondaryFacet)}=${encodeURIComponent(slug)}`,
        count,
      }))

    // Featured tiles: published products in this group with an image, excluding demo products unless DEMO_CATALOG=1
    const eligibleFeatured = groupHits.filter(
      (h) => hasValidImage(h) && (includeDemoCatalog || !h.demo)
    )

    const chosen: SearchProductHit[] = []
    const chosenIds = new Set<string>()
    const preferredHandles = Array.isArray(group.menu?.featuredHandles)
      ? group.menu.featuredHandles
      : []

    for (const pref of preferredHandles) {
      if (chosen.length >= maxFeatured) break
      const match = eligibleFeatured.find(
        (h) => h.handle === pref && !chosenIds.has(h.id)
      )
      if (match) {
        chosen.push(match)
        chosenIds.add(match.id)
      }
    }

    if (chosen.length < maxFeatured) {
      const rankedFallback = [...eligibleFeatured]
        .filter((h) => !chosenIds.has(h.id))
        .sort((a, b) => {
          const aBest = a.badge?.kind === "bestseller" ? 2 : a.badge?.kind === "popular" ? 1 : 0
          const bBest = b.badge?.kind === "bestseller" ? 2 : b.badge?.kind === "popular" ? 1 : 0
          if (bBest !== aBest) return bBest - aBest
          const aReviews = a.rating_count ?? a.review_count ?? 0
          const bReviews = b.rating_count ?? b.review_count ?? 0
          if (bReviews !== aReviews) return bReviews - aReviews
          return a.title.localeCompare(b.title)
        })

      for (const candidate of rankedFallback) {
        if (chosen.length >= maxFeatured) break
        chosen.push(candidate)
        chosenIds.add(candidate.id)
      }
    }

    const featured: MegaMenuFeaturedTile[] = chosen.slice(0, maxFeatured).map((hit) => ({
      id: hit.id,
      handle: hit.handle,
      label: hit.title,
      href: productHref({ id: hit.id, handle: hit.handle }),
      image: hit.thumbnail as string,
      price: typeof hit.price_min === "number" && hit.price_min > 0 ? hit.price_min : null,
    }))

    return {
      name: group.name,
      slug: group.slug,
      description: group.description,
      allHref: `/shop/${group.slug}`,
      totalCount: groupHits.length,
      hasPanel: groupHits.length > 0 && productTypes.length > 0,
      productTypes,
      secondaryHeading,
      secondaryFacet,
      secondaryItems,
      featured,
    }
  })
}

function hitMatchesTopic(hit: SearchProductHit, topic: TopicTile): boolean {
  const href = (topic.href || "").trim().toLowerCase()
  const slug = (topic.slug || "").trim().toLowerCase()
  const prodType = (hit.product_type || "").toLowerCase()

  const shopMatch = href.match(/^\/shop\/([a-z0-9-]+)$/)
  if (shopMatch) {
    return prodType === shopMatch[1]
  }

  const exploreMatch = href.match(/^\/explore\/([a-z0-9-]+)$/)
  const targetSlug = exploreMatch ? exploreMatch[1] : slug
  if (!targetSlug) return false

  if (prodType === targetSlug) return true
  const allTags = [
    ...(hit.recipient || []),
    ...(hit.occasion || []),
    ...(hit.interest || []),
    ...(hit.style || []),
  ].map((t) => t.toLowerCase())
  return allTags.includes(targetSlug)
}

/**
 * Builds home page topic tiles strictly from topics that have at least one
 * published product with a real image, using that published product's image so
 * no tile can ever render as an empty grey circle.
 */
export function buildLiveTopicTiles(
  topics: TopicTile[],
  hits: SearchProductHit[],
  options: { includeDemoCatalog?: boolean } = {}
): LiveTopicTile[] {
  const includeDemoCatalog = Boolean(options.includeDemoCatalog)
  const out: LiveTopicTile[] = []

  for (const topic of topics) {
    const matching = hits.filter(
      (h) => hasValidImage(h) && hitMatchesTopic(h, topic)
    )
    if (matching.length === 0) continue

    const preferredPool = matching.filter((h) => includeDemoCatalog || !h.demo)
    const pool = preferredPool.length > 0 ? preferredPool : matching
    // Prefer a product whose thumbnail matches the configured image if it exists in pool; otherwise top rated / first real product
    const exactImageMatch = pool.find((h) => h.thumbnail === topic.image)
    const chosen =
      exactImageMatch ??
      [...pool].sort((a, b) => {
        const aScore = (a.rating_count ?? a.review_count ?? 0)
        const bScore = (b.rating_count ?? b.review_count ?? 0)
        if (bScore !== aScore) return bScore - aScore
        return a.title.localeCompare(b.title)
      })[0]

    if (!chosen?.thumbnail) continue
    out.push({
      slug: topic.slug,
      label: topic.label,
      href: topic.href,
      image: chosen.thumbnail,
      imageAlt: topic.imageAlt || chosen.title,
      count: matching.length,
    })
  }

  return out
}

/**
 * Builds the `/create` page directory of product types that accept
 * personalisation, with the real starting price and thumbnail for each.
 */
export function buildPersonalisedCreateTypes(
  groups: CategoryGroup[],
  personalisedTypes: Record<string, boolean>,
  hits: SearchProductHit[]
): CreatePersonalisedTypeCard[] {
  const out: CreatePersonalisedTypeCard[] = []

  for (const group of groups) {
    for (const typeEntry of group.types) {
      const typeKey = typeEntry.type.toLowerCase()
      const matching = hits.filter(
        (h) =>
          (h.product_type || "").toLowerCase() === typeKey &&
          (h.is_personalised ?? Boolean(personalisedTypes[typeEntry.type])) &&
          typeof h.price_min === "number" &&
          h.price_min > 0 &&
          hasValidImage(h)
      )
      if (matching.length === 0) continue

      const startingPrice = Math.min(...matching.map((h) => h.price_min))
      const topProduct = [...matching].sort((a, b) => {
        const aBest = a.badge?.kind === "bestseller" ? 2 : a.badge?.kind === "popular" ? 1 : 0
        const bBest = b.badge?.kind === "bestseller" ? 2 : b.badge?.kind === "popular" ? 1 : 0
        if (bBest !== aBest) return bBest - aBest
        const aRev = a.rating_count ?? a.review_count ?? 0
        const bRev = b.rating_count ?? b.review_count ?? 0
        if (bRev !== aRev) return bRev - aRev
        return a.price_min - b.price_min
      })[0]

      out.push({
        type: typeEntry.type,
        name: typeEntry.name,
        groupName: group.name,
        groupSlug: group.slug,
        href: `/shop/${typeEntry.type}`,
        sampleProductHref: topProduct
          ? `${productHref({ id: topProduct.id, handle: topProduct.handle })}#personalise`
          : null,
        startingPrice,
        count: matching.length,
        image: topProduct.thumbnail as string,
        imageAlt: `${typeEntry.name} personalization preview: ${topProduct.title}`,
      })
    }
  }

  return out
}

export function resolveSiteTrustItems(site: SiteData): TrustItem[] {
  if (Array.isArray(site.trust) && site.trust.length > 0) {
    return site.trust.slice(0, 3)
  }
  const fallbackIcons: TrustIconName[] = ["printer", "eye", "shield-check"]
  return (site.trustStatements || []).slice(0, 3).map((s, idx) => ({
    icon: fallbackIcons[idx % fallbackIcons.length],
    lead: s.text,
    detail: "",
    placeholder: s.placeholder,
  }))
}

export function resolveTrendingChips(trending: TrendingData): TrendingChip[] {
  if (Array.isArray(trending.chips) && trending.chips.length > 0) {
    return trending.chips
  }
  return (trending.terms || []).slice(0, 7).map((term) => ({
    label: term,
    href: `/search?q=${encodeURIComponent(term)}`,
  }))
}
