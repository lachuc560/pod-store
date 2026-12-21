import type { SearchProductHit } from "./search"
import type { CategoriesData, HomeConfig, SitePromoConfig } from "./site-data"

export interface ProductTypeTileItem {
  type: string
  name: string
  href: string
  image: string
  imageAlt: string
  count: number
}

export interface SeasonalShortcutItem {
  productType: string
  label: string
  href: string
  image: string
  imageAlt: string
  count: number
}

export interface ResolvedThemedGiftBlock {
  id: string
  title: string
  subtitle: string
  linkLabel: string
  href: string
  leadImage: string
  leadImageAlt: string
  products: SearchProductHit[]
  compactProducts: SearchProductHit[]
}

export interface CountdownParts {
  active: boolean
  days: number
  hours: number
  minutes: number
}

export function computeCountdownParts(endDateIso: string, nowMs = Date.now()): CountdownParts {
  if (!endDateIso) return { active: false, days: 0, hours: 0, minutes: 0 }
  const endMs = Date.parse(endDateIso)
  if (!Number.isFinite(endMs) || nowMs >= endMs) {
    return { active: false, days: 0, hours: 0, minutes: 0 }
  }
  const diffMinutes = Math.max(1, Math.floor((endMs - nowMs) / 60_000))
  const days = Math.floor(diffMinutes / (24 * 60))
  const hours = Math.floor((diffMinutes % (24 * 60)) / 60)
  const minutes = diffMinutes % 60
  return { active: true, days, hours, minutes }
}

/**
 * Only product types that have at least one published product with a real thumbnail are included.
 */
export function buildProductTypeTiles(
  categories: CategoriesData,
  hits: SearchProductHit[]
): ProductTypeTileItem[] {
  const byType = new Map<string, { count: number; sample: SearchProductHit | null }>()
  for (const hit of hits) {
    const entry = byType.get(hit.product_type) || { count: 0, sample: null }
    entry.count += 1
    if (!entry.sample && hit.thumbnail) {
      entry.sample = hit
    }
    byType.set(hit.product_type, entry)
  }

  const out: ProductTypeTileItem[] = []
  for (const group of categories.groups) {
    for (const t of group.types) {
      const live = byType.get(t.type)
      if (!live || live.count <= 0 || !live.sample?.thumbnail) continue
      out.push({
        type: t.type,
        name: t.name,
        href: `/shop/${t.type}`,
        image: live.sample.thumbnail,
        imageAlt: live.sample.title,
        count: live.count,
      })
    }
  }
  return out
}

export function buildSeasonalShortcuts(
  homeConfig: HomeConfig,
  hits: SearchProductHit[]
): SeasonalShortcutItem[] {
  const byType = new Map<string, { count: number; sample: SearchProductHit | null }>()
  for (const hit of hits) {
    const entry = byType.get(hit.product_type) || { count: 0, sample: null }
    entry.count += 1
    if (!entry.sample && hit.thumbnail) entry.sample = hit
    byType.set(hit.product_type, entry)
  }

  const out: SeasonalShortcutItem[] = []
  for (const sc of homeConfig.seasonalShortcuts || []) {
    const live = byType.get(sc.productType)
    if (!live || live.count <= 0 || !live.sample?.thumbnail) continue
    out.push({
      productType: sc.productType,
      label: sc.label,
      href: sc.href,
      image: live.sample.thumbnail,
      imageAlt: live.sample.title,
      count: live.count,
    })
    if (out.length >= 3) break
  }
  return out
}

function matchesTagGroup(
  hit: SearchProductHit,
  tags: {
    recipient?: string[]
    occasion?: string[]
    interest?: string[]
    style?: string[]
    product_type?: string[]
  }
): boolean {
  const checks: Array<[string[] | undefined, string[] | undefined]> = [
    [tags.recipient, hit.recipient],
    [tags.occasion, hit.occasion],
    [tags.interest, hit.interest],
    [tags.style, hit.style],
  ]
  let hasAnyRule = false
  for (const [wanted, actual] of checks) {
    if (wanted && wanted.length > 0) {
      hasAnyRule = true
      const set = new Set((actual || []).map((v) => v.toLowerCase()))
      if (wanted.some((w) => set.has(w.toLowerCase()))) return true
    }
  }
  if (tags.product_type && tags.product_type.length > 0) {
    hasAnyRule = true
    if (tags.product_type.includes(hit.product_type)) return true
  }
  return !hasAnyRule
}

/**
 * Derives a stable design key for a product hit so a single row never repeats
 * the same design across multiple product types (e.g. hoodie + sweatshirt).
 */
export function getProductDesignKey(hit: SearchProductHit): string {
  const handle = (hit.handle || "").trim().toLowerCase()
  const type = (hit.product_type || "").trim().toLowerCase()
  if (handle && type && handle.endsWith(`-${type}`) && handle.length > type.length + 1) {
    return handle.slice(0, -(type.length + 1))
  }
  const title = (hit.title || "").trim().toLowerCase().replace(/\s+/g, " ")
  if (title) return title
  return handle || hit.id
}

function compareDesignVariantRank(a: SearchProductHit, b: SearchProductHit): number {
  const ordersDiff = (b.orders_30d ?? 0) - (a.orders_30d ?? 0)
  if (ordersDiff !== 0) return ordersDiff
  const cartsDiff = (b.carts_7d ?? 0) - (a.carts_7d ?? 0)
  if (cartsDiff !== 0) return cartsDiff
  const ratingDiff = (b.rating_count ?? b.review_count ?? 0) - (a.rating_count ?? a.review_count ?? 0)
  if (ratingDiff !== 0) return ratingDiff
  return 0
}

/**
 * Deduplicates a product row so at most one card per design appears, selecting
 * the best seller (or first variant on ties) while preserving first-seen order.
 */
export function dedupeProductsByDesign(
  hits: SearchProductHit[],
  limit?: number
): SearchProductHit[] {
  const groups = new Map<string, { order: number; best: SearchProductHit }>()
  const titleToKey = new Map<string, string>()

  for (let i = 0; i < hits.length; i++) {
    const hit = hits[i]
    const normTitle = (hit.title || "").trim().toLowerCase().replace(/\s+/g, " ")
    const rawKey = getProductDesignKey(hit)
    const key = (normTitle && titleToKey.get(normTitle)) || rawKey
    if (normTitle && !titleToKey.has(normTitle)) {
      titleToKey.set(normTitle, key)
    }

    const existing = groups.get(key)
    if (!existing) {
      groups.set(key, { order: i, best: hit })
    } else if (compareDesignVariantRank(hit, existing.best) < 0) {
      existing.best = hit
    }
  }

  const ordered = [...groups.values()]
    .sort((a, b) => a.order - b.order)
    .map((entry) => entry.best)

  return typeof limit === "number" ? ordered.slice(0, limit) : ordered
}

/**
 * Themed gift blocks are shown ONLY when at least two matching published products exist.
 * Lead picture comes from a published product.
 */
export function resolveThemedGiftBlocks(
  homeConfig: HomeConfig,
  hits: SearchProductHit[]
): ResolvedThemedGiftBlock[] {
  const out: ResolvedThemedGiftBlock[] = []

  for (const block of homeConfig.themedBlocks || []) {
    const matching = dedupeProductsByDesign(
      hits.filter((h) => matchesTagGroup(h, block.tags || {}))
    )
    if (matching.length < 2) continue

    const leadProduct =
      (block.leadProductHandle
        ? matching.find((h) => h.handle === block.leadProductHandle && Boolean(h.thumbnail))
        : null) ||
      matching.find((h) => Boolean(h.thumbnail)) ||
      null

    if (!leadProduct?.thumbnail) continue

    // Pick two matching products for desktop (preferring ones distinct from the lead if >= 3 exist)
    const nonLead = matching.filter((h) => h.id !== leadProduct.id)
    const chosen = nonLead.length >= 2 ? nonLead.slice(0, 2) : matching.slice(0, 2)
    if (chosen.length < 2) continue

    // N29: Compact phone row shows up to 4 deduplicated cards, starting with the 2 desktop picks
    const compactProducts: SearchProductHit[] = [...chosen]
    for (const candidate of matching) {
      if (compactProducts.length >= 4) break
      if (!compactProducts.some((c) => c.id === candidate.id)) {
        compactProducts.push(candidate)
      }
    }

    out.push({
      id: block.id,
      title: block.title,
      subtitle: block.subtitle,
      linkLabel: block.linkLabel,
      href: block.href,
      leadImage: leadProduct.thumbnail,
      leadImageAlt: leadProduct.title,
      products: chosen,
      compactProducts,
    })
  }

  return out
}

export function shouldShowPromoBanner(input: {
  promo: SitePromoConfig | null | undefined
  activeInMedusa: boolean
  now?: Date
}): boolean {
  const { promo, activeInMedusa, now = new Date() } = input
  if (!activeInMedusa || !promo || !promo.code.trim() || !promo.text.trim()) {
    return false
  }
  const nowMs = now.getTime()
  if (promo.start) {
    const startMs = Date.parse(promo.start)
    if (!Number.isFinite(startMs) || nowMs < startMs) return false
  }
  if (promo.end) {
    const endMs = Date.parse(promo.end)
    if (!Number.isFinite(endMs) || nowMs > endMs) return false
  }
  return true
}
