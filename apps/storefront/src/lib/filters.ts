export const LISTING_LIMITS = [20, 40, 60] as const
export type ListingLimit = (typeof LISTING_LIMITS)[number]

export type MultiFilterKey =
  | "type"
  | "recipient"
  | "occasion"
  | "interest"
  | "style"
  | "colour"
  | "ship_from"

export type FilterKey = MultiFilterKey | "price"

export const MULTI_FILTER_KEYS: readonly MultiFilterKey[] = [
  "type",
  "recipient",
  "occasion",
  "interest",
  "style",
  "colour",
  "ship_from",
]

export const BASE_SORT_OPTIONS = [
  { value: "featured", label: "Featured" },
  { value: "newest", label: "Newest" },
  { value: "price_asc", label: "Price: low to high" },
  { value: "price_desc", label: "Price: high to low" },
] as const

export const EXTRA_SORT_OPTIONS = [
  { value: "best_selling", label: "Best selling" },
  { value: "top_discount", label: "Top discount" },
  { value: "most_viewed", label: "Most viewed" },
] as const

export const SORT_OPTIONS = [...BASE_SORT_OPTIONS, ...EXTRA_SORT_OPTIONS] as const

export type SortValue = (typeof SORT_OPTIONS)[number]["value"]

export interface SortOptionItem {
  value: SortValue
  label: string
}

/**
 * Returns only the sorts backed by real data in the current listing.
 * Base sorts (featured, newest, price_asc, price_desc) are always offered;
 * best_selling, top_discount, and most_viewed are only offered when included in availableSorts.
 */
export function getAvailableSortOptions(availableSorts?: readonly string[] | null): SortOptionItem[] {
  const allowedExtra = new Set(availableSorts || [])
  return [
    ...BASE_SORT_OPTIONS,
    ...EXTRA_SORT_OPTIONS.filter((opt) => allowedExtra.has(opt.value)),
  ]
}

export const PRICE_OPTIONS = [
  { value: "under-20", label: "Under $20" },
  { value: "20-35", label: "$20 to $35" },
  { value: "35+", label: "$35 and up" },
] as const

export interface ListingFilterState {
  q: string
  type: string[]
  recipient: string[]
  occasion: string[]
  interest: string[]
  style: string[]
  colour: string[]
  ship_from: string[]
  price: string
  sort: SortValue
  page: number
  limit: ListingLimit
}

export type RawSearchParams = Record<string, string | string[] | undefined>

function readSingle(val: string | string[] | undefined): string {
  if (Array.isArray(val)) return (val[0] ?? "").trim()
  return typeof val === "string" ? val.trim() : ""
}

function readList(val: string | string[] | undefined): string[] {
  const parts = Array.isArray(val) ? val : typeof val === "string" ? [val] : []
  const items: string[] = []
  for (const part of parts) {
    for (const token of part.split(",")) {
      const trimmed = token.trim()
      if (trimmed) items.push(trimmed)
    }
  }
  return [...new Set(items)]
}

function parseSort(raw: string): SortValue {
  switch (raw.toLowerCase()) {
    case "newest":
      return "newest"
    case "price_asc":
      return "price_asc"
    case "price_desc":
      return "price_desc"
    case "best_selling":
      return "best_selling"
    case "top_discount":
      return "top_discount"
    case "most_viewed":
      return "most_viewed"
    default:
      return "featured"
  }
}

function parseLimit(raw: string): ListingLimit {
  const num = Number.parseInt(raw, 10)
  if (num === 40 || num === 60) return num
  return 20
}

function parsePage(raw: string): number {
  const num = Number.parseInt(raw, 10)
  return Number.isFinite(num) && num >= 1 ? num : 1
}

export function parseListingFilters(params: RawSearchParams): ListingFilterState {
  return {
    q: readSingle(params.q),
    type: readList(params.type),
    recipient: readList(params.recipient),
    occasion: readList(params.occasion),
    interest: readList(params.interest),
    style: readList(params.style),
    colour: readList(params.colour ?? params.color),
    ship_from: readList(params.ship_from),
    price: readSingle(params.price),
    sort: parseSort(readSingle(params.sort)),
    page: parsePage(readSingle(params.page)),
    limit: parseLimit(readSingle(params.limit)),
  }
}

export function buildFilterUrl(
  basePath: string,
  current: ListingFilterState,
  patch: Partial<ListingFilterState> = {}
): string {
  const isFilterChange =
    patch.type !== undefined ||
    patch.recipient !== undefined ||
    patch.occasion !== undefined ||
    patch.interest !== undefined ||
    patch.style !== undefined ||
    patch.colour !== undefined ||
    patch.ship_from !== undefined ||
    patch.price !== undefined ||
    patch.sort !== undefined ||
    patch.limit !== undefined ||
    patch.q !== undefined

  const next: ListingFilterState = {
    ...current,
    ...patch,
    page: patch.page !== undefined ? patch.page : isFilterChange ? 1 : current.page,
  }

  const sp = new URLSearchParams()
  if (next.q) sp.set("q", next.q)
  for (const key of MULTI_FILTER_KEYS) {
    const values = [...new Set(next[key].map((v) => v.trim()).filter(Boolean))]
    if (values.length > 0) {
      sp.set(key, values.join(","))
    }
  }
  if (next.price) sp.set("price", next.price)
  if (next.sort && next.sort !== "featured") sp.set("sort", next.sort)
  if (next.page > 1) sp.set("page", String(next.page))
  if (next.limit !== 20) sp.set("limit", String(next.limit))

  const qs = sp.toString()
  return qs ? `${basePath}?${qs}` : basePath
}

export function toggleMultiFilter(
  current: ListingFilterState,
  key: MultiFilterKey,
  value: string
): Partial<ListingFilterState> {
  const existing = current[key]
  const next = existing.includes(value)
    ? existing.filter((item) => item !== value)
    : [...existing, value]
  return { [key]: next, page: 1 }
}

export function clearAllFilters(current: ListingFilterState): ListingFilterState {
  return {
    q: current.q,
    type: [],
    recipient: [],
    occasion: [],
    interest: [],
    style: [],
    colour: [],
    ship_from: [],
    price: "",
    sort: current.sort,
    page: 1,
    limit: current.limit,
  }
}

export function countActiveFilters(state: ListingFilterState): number {
  let count = 0
  for (const key of MULTI_FILTER_KEYS) {
    count += state[key].length
  }
  if (state.price) count += 1
  return count
}

export function hasActiveFiltersOrSort(state: ListingFilterState): boolean {
  if (countActiveFilters(state) > 0) return true
  if (state.sort !== "featured") return true
  return false
}

export function productHref(product: { id: string; handle: string }): string {
  return `/${product.handle}-p${product.id}`
}

export function calculateSavingsPercent(
  price: number,
  compareAt: number | null | undefined
): number | null {
  if (typeof compareAt !== "number" || !Number.isFinite(compareAt)) return null
  if (compareAt <= price || price <= 0) return null
  const pct = Math.round(((compareAt - price) / compareAt) * 100)
  return pct > 0 ? pct : null
}

export function calculateSavingsAmount(
  price: number,
  compareAt: number | null | undefined
): number | null {
  if (typeof compareAt !== "number" || !Number.isFinite(compareAt)) return null
  if (compareAt <= price || price <= 0) return null
  const diff = Number((compareAt - price).toFixed(2))
  return diff > 0 ? diff : null
}

const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
]

export function formatShortCalendarDate(iso: string | null | undefined): string | null {
  if (typeof iso !== "string") return null
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim())
  if (!m) return null
  const monthIdx = Number(m[2]) - 1
  const day = Number(m[3])
  const month = SHORT_MONTHS[monthIdx]
  if (!month || !Number.isFinite(day) || day < 1 || day > 31) return null
  return `${month} ${day}`
}

export interface CardDeliverySummaryInput {
  arrival_dates?: { start?: string; end?: string } | null
  next_holiday?: {
    name?: string
    holiday_date?: string
    order_by_date?: string
    can_make_it?: boolean
  } | null
}

export type CardDeliveryLine =
  | { kind: "estimate"; text: string; holidayNote: string | null }
  | { kind: "ship_from"; text: string; holidayNote: null }

export function formatCardDeliveryLine(
  estimate: CardDeliverySummaryInput | null | undefined,
  shipFrom: string | string[] | null | undefined
): CardDeliveryLine | null {
  const arrivalEnd = estimate?.arrival_dates?.end
  const formattedEnd = formatShortCalendarDate(arrivalEnd)
  if (formattedEnd && arrivalEnd) {
    const holiday = estimate?.next_holiday
    let holidayNote: string | null = null
    if (
      holiday &&
      holiday.can_make_it === true &&
      typeof holiday.name === "string" &&
      holiday.name.trim().length > 0 &&
      typeof holiday.holiday_date === "string" &&
      arrivalEnd < holiday.holiday_date
    ) {
      holidayNote = `Before ${holiday.name.trim()}`
    }
    return {
      kind: "estimate",
      text: `Arrives by ${formattedEnd}`,
      holidayNote,
    }
  }

  const shipLabel = formatShipFrom(shipFrom)
  if (shipLabel) {
    return {
      kind: "ship_from",
      text: shipLabel,
      holidayNote: null,
    }
  }
  return null
}

export function formatReviewerShortName(rawName: string): string {
  const parts = rawName
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (parts.length === 0) return "Customer"
  if (parts.length === 1) return parts[0]
  const first = parts[0]
  const lastInitial = parts[parts.length - 1][0]?.toUpperCase()
  return lastInitial ? `${first} ${lastInitial}.` : first
}

export type ReviewProvenance = "verified_order" | "imported" | "demo"

export function formatReviewVerificationLabel(
  verified: boolean,
  source?: string | null,
  provenance?: ReviewProvenance | string | null
): string | null {
  const normProv = typeof provenance === "string" ? provenance.trim().toLowerCase() : ""
  const cleanSource = typeof source === "string" ? source.trim() : ""

  if (normProv === "demo") {
    return null
  }
  if (normProv === "imported") {
    return cleanSource ? `Imported review (${cleanSource})` : "Imported review"
  }
  if (normProv === "verified_order") {
    return "Verified purchase"
  }

  // Fallback when provenance is omitted on older payloads:
  if (
    cleanSource &&
    !["store", "direct", "website", "pod-store"].includes(cleanSource.toLowerCase())
  ) {
    return `Imported review (${cleanSource})`
  }
  if (!verified) return null
  return "Verified purchase"
}

const COUNTRY_NAMES: Record<string, string> = {
  US: "US",
  VN: "Vietnam",
  UK: "UK",
  GB: "UK",
  CA: "Canada",
  AU: "Australia",
  EU: "EU",
}

export function formatShipFrom(codes: string | string[] | null | undefined): string {
  if (!codes) return ""
  const rawList = Array.isArray(codes) ? codes : [codes]
  const labels: string[] = []
  const seen = new Set<string>()
  for (const code of rawList) {
    if (typeof code !== "string") continue
    const upper = code.trim().toUpperCase()
    if (!upper) continue
    const label = COUNTRY_NAMES[upper] || upper
    if (!seen.has(label)) {
      seen.add(label)
      labels.push(label)
    }
  }
  if (labels.length === 0) return ""
  return `Ships from ${labels.join(", ")}`
}

const FACET_LABELS: Record<string, string> = {
  // product types
  ornament: "Ornaments",
  mug: "Mugs",
  plaque: "Plaques",
  light: "Night Lights",
  blanket: "Blankets",
  sign: "Wooden Signs",
  keychain: "Keychains",
  tumbler: "Tumblers",
  tshirt: "T-Shirts",
  hoodie: "Hoodies",
  sweatshirt: "Sweatshirts",
  canvas: "Canvas Prints",
  poster: "Posters",
  pillow: "Pillows",
  // occasions
  mothers: "Mother's Day",
  fathers: "Father's Day",
  valentine: "Valentine's Day",
  christmas: "Christmas",
  housewarming: "Housewarming",
  birthday: "Birthday",
  anniversary: "Anniversary",
  wedding: "Wedding",
  baby: "New Baby",
  graduation: "Graduation",
  teacher: "Teacher Appreciation",
  memorial: "Memorial",
  // recipients
  mom: "Mom",
  dad: "Dad",
  her: "Her",
  him: "Him",
  couples: "Couples",
  family: "Family",
  parents: "Parents",
  grandparents: "Grandparents",
  kids: "Kids",
  teachers: "Teachers",
  friends: "Friends",
  pets: "Pet Owners",
  // ship from
  US: "United States",
  VN: "Vietnam",
  UK: "United Kingdom",
  CA: "Canada",
  AU: "Australia",
  // price
  "under-20": "Under $20",
  "20-35": "$20 to $35",
  "35+": "$35 and up",
}

export function formatFacetLabel(rawValue: string): string {
  if (FACET_LABELS[rawValue]) return FACET_LABELS[rawValue]
  const lower = rawValue.toLowerCase()
  if (FACET_LABELS[lower]) return FACET_LABELS[lower]
  return rawValue
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
}

export function formatFacetGroupName(key: FilterKey): string {
  switch (key) {
    case "type":
      return "Product type"
    case "recipient":
      return "Recipient"
    case "occasion":
      return "Occasion"
    case "interest":
      return "Interest"
    case "style":
      return "Style"
    case "colour":
      return "Color"
    case "ship_from":
      return "Ships from"
    case "price":
      return "Price"
  }
}

export function formatPriceUsd(amount: number): string {
  return `$${amount.toFixed(2)}`
}
