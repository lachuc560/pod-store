import type { RelatedSearchTile } from "@/lib/related-products"
import type { SearchProductHit } from "@/lib/search"

/**
 * Tile shown in "Explore related searches". `image` is null when no product photo is left that
 * another tile has not already used; the tile then renders a neutral icon instead of repeating
 * a photo.
 */
export interface ExploreTile {
  key: string
  label: string
  href: string
  image: string | null
  imageAlt: string
  count: number
}

type TagHit = Pick<
  SearchProductHit,
  "product_type" | "recipient" | "occasion" | "interest" | "style" | "thumbnail" | "demo" | "title"
>

/**
 * Near-duplicate search terms share one group; only the first tile of a group is kept.
 * The label is correct English for shoppers ("Gifts for Mom", "Mother's Day gifts").
 */
const TERM_GROUPS: Array<{ group: string; label: string; slugs: string[] }> = [
  { group: "mom", label: "Gifts for Mom", slugs: ["mom", "moms", "mum", "mums", "mother", "mothers", "her", "for-her", "mothers-day", "mother-s-day", "mom-gifts"] },
  { group: "dad", label: "Gifts for Dad", slugs: ["dad", "dads", "father", "fathers", "him", "for-him", "fathers-day", "father-s-day", "dad-gifts"] },
  { group: "parents", label: "Gifts for Parents", slugs: ["parents", "parent"] },
  { group: "grandma", label: "Gifts for Grandma", slugs: ["grandma", "grandmother", "grandmothers", "nana"] },
  { group: "grandpa", label: "Gifts for Grandpa", slugs: ["grandpa", "grandfather", "grandfathers"] },
  { group: "couples", label: "Gifts for couples", slugs: ["couple", "couples"] },
  { group: "kids", label: "Gifts for kids", slugs: ["kid", "kids", "children", "child"] },
  { group: "valentines", label: "Valentine's Day gifts", slugs: ["valentine", "valentines", "valentines-day", "valentine-s-day"] },
]

/** Slugs inside a group that still need their own wording. */
const LABEL_BY_SLUG: Record<string, string> = {
  her: "Gifts for Her",
  "for-her": "Gifts for Her",
  him: "Gifts for Him",
  "for-him": "Gifts for Him",
  "mothers-day": "Mother's Day gifts",
  "mother-s-day": "Mother's Day gifts",
  "fathers-day": "Father's Day gifts",
  "father-s-day": "Father's Day gifts",
}

const GROUP_BY_SLUG = new Map<string, { group: string; label: string }>()
for (const g of TERM_GROUPS) {
  for (const s of g.slugs) GROUP_BY_SLUG.set(s, { group: g.group, label: g.label })
}

function words(slug: string): string {
  return slug.replace(/[-_]+/g, " ").trim()
}

function capitalise(text: string): string {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text
}

function titleCaseSlug(slug: string): string {
  return words(slug).replace(/\b\w/g, (ch) => ch.toUpperCase())
}

function tagsOf(hit: TagHit): Set<string> {
  const out = new Set<string>()
  for (const list of [hit.recipient, hit.occasion, hit.interest, hit.style]) {
    for (const raw of list ?? []) {
      const s = typeof raw === "string" ? raw.trim().toLowerCase() : ""
      if (s) out.add(s)
    }
  }
  return out
}

/** Correct-English label for a topic slug, used when the tile carries the auto-built "Xs Gifts". */
export function labelForTopicSlug(slug: string, isRecipient: boolean): string {
  const s = slug.trim().toLowerCase()
  if (LABEL_BY_SLUG[s]) return LABEL_BY_SLUG[s]
  const known = GROUP_BY_SLUG.get(s)
  if (known) return known.label
  if (/-lovers?$/.test(s)) return `Gifts for ${words(s)}`
  if (isRecipient) return `Gifts for ${words(s)}`
  return `${capitalise(words(s))} gifts`
}

function topicSlugOf(tile: RelatedSearchTile): string | null {
  return tile.key.startsWith("topic:") ? tile.key.slice("topic:".length).toLowerCase() : null
}

function typeOf(tile: RelatedSearchTile): string | null {
  return tile.key.startsWith("type:") ? tile.key.slice("type:".length).toLowerCase() : null
}

/**
 * Cleans the tiles built by lib/related-products for display:
 * 1. drops near-duplicate terms (Her / Mom / Mothers keep only the first),
 * 2. rewrites auto-built labels ("Mothers Gifts") into correct English ("Gifts for Mom"),
 * 3. gives every tile its own photo: the top catalogue hit for that term whose photo no earlier
 *    tile uses, else null (the tile shows an icon). A photo is never repeated.
 */
export function refineRelatedSearchTiles(
  tiles: RelatedSearchTile[],
  catalogHits: TagHit[]
): ExploreTile[] {
  const recipientSlugs = new Set<string>()
  for (const hit of catalogHits) {
    for (const r of hit.recipient ?? []) {
      if (typeof r === "string" && r.trim()) recipientSlugs.add(r.trim().toLowerCase())
    }
  }

  const seenGroups = new Set<string>()
  const seenLabels = new Set<string>()
  const usedImages = new Set<string>()
  const out: ExploreTile[] = []

  for (const tile of tiles) {
    const slug = topicSlugOf(tile)
    const type = typeOf(tile)

    let label = tile.label.trim()
    let group = tile.key
    if (slug) {
      const known = GROUP_BY_SLUG.get(slug)
      if (known) group = `topic-group:${known.group}`
      const autoLabel = `${titleCaseSlug(slug)} Gifts`
      if (known || label === autoLabel) {
        label = labelForTopicSlug(slug, recipientSlugs.has(slug))
      }
    }
    const labelKey = label.toLowerCase()
    if (seenGroups.has(group) || seenLabels.has(labelKey)) continue
    seenGroups.add(group)
    seenLabels.add(labelKey)

    const matches = catalogHits.filter((h) => {
      if (!h.thumbnail) return false
      if (slug) return tagsOf(h).has(slug)
      if (type) return h.product_type.trim().toLowerCase() === type
      return false
    })
    const ordered = [...matches.filter((h) => !h.demo), ...matches.filter((h) => h.demo)]

    let image: string | null = null
    let imageAlt = ""
    if (tile.image && !usedImages.has(tile.image) && !ordered.some((h) => h.thumbnail === tile.image)) {
      // A curated topic image (site data) that is not a product photo used elsewhere.
      image = tile.image
      imageAlt = tile.imageAlt
    } else {
      const pick = ordered.find((h) => h.thumbnail && !usedImages.has(h.thumbnail))
      if (pick?.thumbnail) {
        image = pick.thumbnail
        imageAlt = pick.title
      }
    }
    if (image) usedImages.add(image)

    out.push({
      key: tile.key,
      label,
      href: tile.href,
      image,
      imageAlt: image ? imageAlt : "",
      count: tile.count,
    })
  }

  return out
}
