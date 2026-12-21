import type { SearchProductHit } from "./search"
import type { CategoriesData, TopicTile } from "./site-data"

export interface DesignTagSet {
  recipient?: string[]
  occasion?: string[]
  interest?: string[]
  style?: string[]
}

export interface RankRelatedProductsInput {
  currentId: string
  currentProductType: string
  currentTags: DesignTagSet
  candidates: SearchProductHit[]
  limit?: number
}

function normalizeList(values: string[] | undefined): string[] {
  if (!Array.isArray(values)) return []
  return [
    ...new Set(
      values
        .map((v) => String(v || "").trim().toLowerCase())
        .filter(Boolean)
    ),
  ]
}

function collectCandidateTags(hit: SearchProductHit): Set<string> {
  const tags = new Set<string>()
  for (const val of normalizeList(hit.recipient)) tags.add(`recipient:${val}`)
  for (const val of normalizeList(hit.occasion)) tags.add(`occasion:${val}`)
  for (const val of normalizeList(hit.interest)) tags.add(`interest:${val}`)
  for (const val of normalizeList(hit.style)) tags.add(`style:${val}`)
  return tags
}

/**
 * Ranks related products strictly by:
 * 1. Excluding current product and any demo items
 * 2. Number of shared design tags (recipient, occasion, interest, style)
 * 3. Same product_type tie-breaker / secondary match
 * 4. Stable deterministic ordering by id
 */
export function rankRelatedProducts(input: RankRelatedProductsInput): SearchProductHit[] {
  const limit = Math.max(1, input.limit ?? 12)
  const currentType = input.currentProductType.trim().toLowerCase()

  const currentTagSet = new Set<string>()
  for (const val of normalizeList(input.currentTags.recipient)) currentTagSet.add(`recipient:${val}`)
  for (const val of normalizeList(input.currentTags.occasion)) currentTagSet.add(`occasion:${val}`)
  for (const val of normalizeList(input.currentTags.interest)) currentTagSet.add(`interest:${val}`)
  for (const val of normalizeList(input.currentTags.style)) currentTagSet.add(`style:${val}`)

  const seen = new Set<string>([input.currentId])
  const scored: Array<{ hit: SearchProductHit; sharedTags: number; sameType: number }> = []

  for (const hit of input.candidates) {
    if (!hit || !hit.id || seen.has(hit.id)) continue
    if (hit.demo === true) continue
    seen.add(hit.id)

    const candTags = collectCandidateTags(hit)
    let sharedTags = 0
    for (const t of currentTagSet) {
      if (candTags.has(t)) sharedTags += 1
    }
    const sameType = hit.product_type.trim().toLowerCase() === currentType ? 1 : 0
    scored.push({ hit, sharedTags, sameType })
  }

  scored.sort((a, b) => {
    if (b.sharedTags !== a.sharedTags) return b.sharedTags - a.sharedTags
    if (b.sameType !== a.sameType) return b.sameType - a.sameType
    return a.hit.id.localeCompare(b.hit.id)
  })

  return scored.slice(0, limit).map((s) => s.hit)
}

export interface RelatedSearchTile {
  key: string
  label: string
  href: string
  image: string
  imageAlt: string
  count: number
}

function titleCaseSlug(slug: string): string {
  return slug
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
}

/**
 * Builds up to 12 "Explore related searches" picture tiles linking to `/explore/<topic>`
 * and `/shop/<type>` destinations that share tags or product types with the current product.
 * Only destinations with at least `minProducts` (default 3) published products are included.
 */
export function buildRelatedSearchTiles(input: {
  currentTags: DesignTagSet
  currentProductType: string
  catalogHits: SearchProductHit[]
  categories: CategoriesData
  siteTopics?: TopicTile[]
  minProducts?: number
  limit?: number
}): RelatedSearchTile[] {
  const minProducts = input.minProducts ?? 3
  const limit = input.limit ?? 12
  const currentType = input.currentProductType.trim().toLowerCase()
  const published = input.catalogHits.filter((h) => Boolean(h && h.id && h.thumbnail))

  const topicMap = new Map<string, TopicTile>()
  for (const t of input.siteTopics || []) {
    topicMap.set(t.slug.toLowerCase(), t)
  }

  // Count published products per topic slug and per product type
  const productsByTopic = new Map<string, SearchProductHit[]>()
  const productsByType = new Map<string, SearchProductHit[]>()

  for (const hit of published) {
    const pt = hit.product_type.trim().toLowerCase()
    const typeArr = productsByType.get(pt) ?? []
    typeArr.push(hit)
    productsByType.set(pt, typeArr)

    const slugs = new Set<string>([
      ...normalizeList(hit.recipient),
      ...normalizeList(hit.occasion),
      ...normalizeList(hit.interest),
      ...normalizeList(hit.style),
    ])
    for (const slug of slugs) {
      const arr = productsByTopic.get(slug) ?? []
      arr.push(hit)
      productsByTopic.set(slug, arr)
    }
  }

  const currentTagSlugs = new Set<string>([
    ...normalizeList(input.currentTags.recipient),
    ...normalizeList(input.currentTags.occasion),
    ...normalizeList(input.currentTags.interest),
    ...normalizeList(input.currentTags.style),
  ])

  const tiles: RelatedSearchTile[] = []
  const usedHrefs = new Set<string>()

  const pushTile = (tile: RelatedSearchTile) => {
    if (tiles.length >= limit || usedHrefs.has(tile.href)) return
    usedHrefs.add(tile.href)
    tiles.push(tile)
  }

  // 1. Direct shared tag topics (/explore/<slug>)
  for (const slug of currentTagSlugs) {
    const hits = productsByTopic.get(slug) || []
    if (hits.length < minProducts) continue
    const siteTopic = topicMap.get(slug)
    const sample = hits.find((h) => !h.demo && h.thumbnail) || hits[0]
    if (!sample?.thumbnail) continue
    pushTile({
      key: `topic:${slug}`,
      label: siteTopic?.label || `${titleCaseSlug(slug)} Gifts`,
      href: `/explore/${encodeURIComponent(slug)}`,
      image: siteTopic?.image || sample.thumbnail,
      imageAlt: siteTopic?.imageAlt || sample.title,
      count: hits.length,
    })
  }

  // 2. Product types that share tags with this product (or same category group)
  const typeDefByType = new Map<string, { name: string; slug: string; groupSlug: string }>()
  let currentGroupSlug = ""
  for (const group of input.categories.groups) {
    for (const t of group.types) {
      typeDefByType.set(t.type.toLowerCase(), {
        name: t.name,
        slug: t.slug,
        groupSlug: group.slug,
      })
      if (t.type.toLowerCase() === currentType) {
        currentGroupSlug = group.slug
      }
    }
  }

  const rankedTypes = [...productsByType.entries()]
    .filter(([, hits]) => hits.length >= minProducts)
    .map(([pt, hits]) => {
      let overlap = 0
      for (const h of hits) {
        const slugs = [
          ...normalizeList(h.recipient),
          ...normalizeList(h.occasion),
          ...normalizeList(h.interest),
          ...normalizeList(h.style),
        ]
        if (slugs.some((s) => currentTagSlugs.has(s))) overlap += 1
      }
      const def = typeDefByType.get(pt)
      const sameGroup = def && def.groupSlug === currentGroupSlug ? 1 : 0
      return { pt, hits, overlap, sameGroup, def }
    })
    .sort((a, b) => {
      if (a.pt === currentType && b.pt !== currentType) return -1
      if (b.pt === currentType && a.pt !== currentType) return 1
      if (b.overlap !== a.overlap) return b.overlap - a.overlap
      if (b.sameGroup !== a.sameGroup) return b.sameGroup - a.sameGroup
      return b.hits.length - a.hits.length
    })

  for (const entry of rankedTypes) {
    const def = entry.def
    const sample = entry.hits.find((h) => !h.demo && h.thumbnail) || entry.hits[0]
    if (!sample?.thumbnail) continue
    pushTile({
      key: `type:${entry.pt}`,
      label: def?.name || titleCaseSlug(entry.pt),
      href: `/shop/${encodeURIComponent(entry.pt)}`,
      image: sample.thumbnail,
      imageAlt: sample.title,
      count: entry.hits.length,
    })
  }

  // 3. Remaining popular topics with >= minProducts to reach up to 12 rich tiles
  const extraTopics = [...productsByTopic.entries()]
    .filter(([slug, hits]) => !currentTagSlugs.has(slug) && hits.length >= minProducts)
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))

  for (const [slug, hits] of extraTopics) {
    const siteTopic = topicMap.get(slug)
    const sample = hits.find((h) => !h.demo && h.thumbnail) || hits[0]
    if (!sample?.thumbnail) continue
    pushTile({
      key: `topic:${slug}`,
      label: siteTopic?.label || `${titleCaseSlug(slug)} Gifts`,
      href: `/explore/${encodeURIComponent(slug)}`,
      image: siteTopic?.image || sample.thumbnail,
      imageAlt: siteTopic?.imageAlt || sample.title,
      count: hits.length,
    })
  }

  return tiles.slice(0, limit)
}
