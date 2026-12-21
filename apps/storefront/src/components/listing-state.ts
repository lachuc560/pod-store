import {
  formatFacetLabel,
  type ListingFilterState,
  type MultiFilterKey,
  PRICE_OPTIONS,
} from "@/lib/filters"
import { formatHolidayCutoff, pickHolidayCutoff } from "@/lib/holiday"
import type { SearchProductHit, SearchResult } from "@/lib/search"

/**
 * Pure decisions behind ListingView, kept out of the component so they can be unit tested
 * without rendering.
 */

export interface ListingFact {
  id: "personalised" | "holiday"
  text: string
}

/**
 * The small facts line under the result count. The design count is not repeated here (the
 * result count already says it). The holiday text comes from lib/holiday.ts unchanged.
 */
export function buildListingFacts(
  hits: SearchProductHit[],
  personalisedTypes: Record<string, boolean>
): ListingFact[] {
  const facts: ListingFact[] = []

  if (
    hits.length > 0 &&
    hits.every((h) => h.is_personalised ?? Boolean(personalisedTypes[h.product_type]))
  ) {
    facts.push({ id: "personalised", text: "Personalized free" })
  }

  // Same cut-off and wording as the home hero and product delivery card (lib/holiday.ts).
  const holidayCutoff = pickHolidayCutoff(hits.map((hit) => hit.delivery_estimate))
  if (holidayCutoff && holidayCutoff.canMakeIt) {
    facts.push({ id: "holiday", text: formatHolidayCutoff(holidayCutoff) })
  }

  return facts
}

/** A successful search that returned no products. An error is not a zero-results state. */
export function isZeroResults(searchResult: SearchResult): boolean {
  return searchResult.ok && searchResult.data.hits.length === 0
}

/**
 * The page heading. A free-text search with no results leads with what the shopper typed, so
 * the page does not keep saying "Results for" above nothing.
 */
export function resolveListingHeading(
  title: string,
  query: string,
  zeroResults: boolean
): string {
  const q = query.trim()
  if (zeroResults && q) return `No results for "${q}"`
  return title
}

/**
 * Heading for the fallback row on a zero-results page. "Bestsellers" is only claimed when at
 * least one product in the row has real recorded orders; otherwise the row is "Popular gifts".
 */
export function popularRowHeading(products: SearchProductHit[]): string {
  return products.some((p) => typeof p.orders_30d === "number" && p.orders_30d > 0)
    ? "Bestsellers"
    : "Popular gifts"
}

export interface QuickFilterChip {
  id: string
  key: MultiFilterKey | "price"
  value: string
  label: string
  groupLabel: string
  count: number | null
  selected: boolean
}

/**
 * Chips for the desktop filter bar: the top recipients and every price band. Occasion has its
 * own rail under the first row of products, so it is not repeated here. Every other facet stays
 * in the "More filters" drawer.
 */
export function buildQuickFilterChips(
  facets: Record<string, Record<string, number>>,
  filters: ListingFilterState,
  lockedKeys: MultiFilterKey[],
  maxRecipients = 4
): QuickFilterChip[] {
  const chips: QuickFilterChip[] = []

  if (!lockedKeys.includes("recipient")) {
    const counts = facets.recipient || {}
    const selected = filters.recipient
    const values = new Set<string>([...Object.keys(counts), ...selected])
    const ranked = [...values]
      .map((value) => ({ value, count: counts[value] ?? 0 }))
      .filter((o) => o.count > 0 || selected.includes(o.value))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
    const top = ranked.slice(0, maxRecipients)
    for (const value of selected) {
      if (!top.some((o) => o.value === value)) {
        const match = ranked.find((o) => o.value === value)
        if (match) top.push(match)
      }
    }
    for (const o of top) {
      chips.push({
        id: `recipient-${o.value}`,
        key: "recipient",
        value: o.value,
        label: formatFacetLabel(o.value),
        groupLabel: "Recipient",
        count: o.count,
        selected: selected.includes(o.value),
      })
    }
  }

  for (const opt of PRICE_OPTIONS) {
    chips.push({
      id: `price-${opt.value}`,
      key: "price",
      value: opt.value,
      label: opt.label,
      groupLabel: "Price",
      count: null,
      selected: filters.price === opt.value,
    })
  }

  return chips
}
