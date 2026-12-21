import { formatFacetLabel } from "@/lib/filters"
import type { SearchProductHit } from "@/lib/search"

/**
 * Theme page header data, built only from what the catalogue returned for this theme. No claim
 * here goes beyond the theme name, the product count and the product types present.
 */

export interface ThemeRelatedLink {
  label: string
  href: string
}

/**
 * One neutral sentence for the theme intro. With no products it says nothing (the page shows
 * its zero-results state instead).
 */
export function buildThemeIntro(
  label: string,
  total: number,
  typeCounts: Record<string, number>
): string {
  if (total <= 0) return ""
  const types = Object.entries(typeCounts)
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([type]) => formatFacetLabel(type).toLowerCase())
  const designs = `${total} ${label.toLowerCase()} gift ${total === 1 ? "design" : "designs"}`
  if (types.length === 0) return `${designs}, each printed to order.`
  if (types.length === 1) return `${designs} in ${types[0]}, each printed to order.`
  const shown = types.slice(0, 3)
  const rest = types.length - shown.length
  const list =
    rest > 0
      ? `${shown.join(", ")} and ${rest} more ${rest === 1 ? "type" : "types"}`
      : `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`
  return `${designs} across ${list}, each printed to order.`
}

/** The picture for the theme header: the top product's thumbnail, or none. */
export function pickThemeLeadImage(
  hits: SearchProductHit[]
): { src: string; alt: string } | null {
  const top = hits.find((h) => typeof h.thumbnail === "string" && h.thumbnail.trim().length > 0)
  if (!top || !top.thumbnail) return null
  // Decorative: the same product appears, named, in the grid below.
  return { src: top.thumbnail, alt: "" }
}

/**
 * Links to other recipient and occasion themes that products in this theme also belong to,
 * most products first. The current theme is left out.
 */
export function buildRelatedThemeLinks(
  facets: Record<string, Record<string, number>>,
  current: string,
  allowed: { recipient: string[]; occasion: string[] },
  max = 6
): ThemeRelatedLink[] {
  const seen = new Set<string>([current.toLowerCase()])
  const ranked: Array<{ slug: string; count: number }> = []
  for (const key of ["recipient", "occasion"] as const) {
    const allowedSet = new Set(allowed[key])
    for (const [slug, count] of Object.entries(facets[key] || {})) {
      const norm = slug.toLowerCase()
      if (count <= 0 || seen.has(norm) || !allowedSet.has(norm)) continue
      seen.add(norm)
      ranked.push({ slug: norm, count })
    }
  }
  return ranked
    .sort((a, b) => b.count - a.count || a.slug.localeCompare(b.slug))
    .slice(0, max)
    .map(({ slug }) => ({
      label: `${formatFacetLabel(slug)} gifts`,
      href: `/explore/${encodeURIComponent(slug)}`,
    }))
}
