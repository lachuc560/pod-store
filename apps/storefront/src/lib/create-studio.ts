import type { SearchProductHit } from "./search"
import type { CategoryGroup } from "./site-data"

export interface CreateStudioType {
  type: string
  name: string
  hits: SearchProductHit[]
}

export interface CreateStudioSelection {
  type: CreateStudioType
  design: SearchProductHit
}

function rank(hit: SearchProductHit): number {
  const badge = hit.badge?.kind === "bestseller" ? 2 : hit.badge?.kind === "popular" ? 1 : 0
  return (hit.accepts_photo ? 1000 : 0) + badge * 100 + Math.min(99, hit.rating_count ?? 0)
}

/** Product types with something to personalize, each with "your own photo" designs first. */
export function buildCreateStudioTypes(
  groups: CategoryGroup[],
  hits: SearchProductHit[]
): CreateStudioType[] {
  return groups
    .flatMap((g) => g.types)
    .map(({ type, name }) => ({
      type,
      name,
      hits: hits
        .filter(
          (h) =>
            h.product_type?.toLowerCase() === type.toLowerCase() &&
            h.is_personalised === true &&
            h.price_min > 0 &&
            Boolean(h.thumbnail)
        )
        .sort((a, b) => rank(b) - rank(a) || a.title.localeCompare(b.title)),
    }))
    .filter((t) => t.hits.length > 0)
}

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim().toLowerCase() ?? ""
}

/** Reads `?type=&design=`. An unknown type starts over, an unknown design takes the first one. */
export function resolveCreateSelection(
  types: CreateStudioType[],
  params: Record<string, string | string[] | undefined>
): CreateStudioSelection | null {
  const type = types.find((t) => t.type.toLowerCase() === first(params.type))
  if (!type) return null
  const wanted = first(params.design)
  return { type, design: type.hits.find((h) => h.handle.toLowerCase() === wanted) ?? type.hits[0] }
}

export function createStudioHref(type: string, designHandle?: string): string {
  const query = new URLSearchParams({ type })
  if (designHandle) query.set("design", designHandle)
  return `/create?${query}`
}
