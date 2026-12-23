import { readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"

export interface CategoryType {
  type: string
  name: string
  slug: string
}

export type CategoryMenuFacet = "recipient" | "occasion" | "interest" | "style"

export interface CategoryGroupMenu {
  secondaryFacet?: CategoryMenuFacet
  secondaryHeading?: string
  featuredHandles?: string[]
}

export interface CategoryGroup {
  name: string
  slug: string
  description: string
  types: CategoryType[]
  menu?: CategoryGroupMenu
}

export interface CategoriesData {
  groups: CategoryGroup[]
}

export interface FacetsData {
  recipient: string[]
  occasion: string[]
  interest: string[]
  style: string[]
}

export type TrustIconName = "printer" | "eye" | "shield-check"

export interface TrustItem {
  icon: TrustIconName
  lead: string
  detail: string
  placeholder?: boolean
}

export interface TrustStatement {
  text: string
  placeholder?: boolean
}

export interface SeasonalConfig {
  badge: string
  heading: string
  subheading: string
  ctaLabel: string
  ctaHref: string
  secondaryLabel: string
  secondaryHref: string
  image: string
  imageAlt: string
  endDate?: string
  endDateLabel?: string
  evergreen?: boolean
  placeholder?: boolean
}

export interface TopicTile {
  slug: string
  label: string
  href: string
  image: string
  imageAlt: string
}

export interface RecipientTile {
  slug: string
  label: string
  caption: string
  href: string
  image: string
  imageAlt: string
}

export interface FooterLinkGroup {
  heading: string
  links: Array<{ label: string; href: string; placeholder?: boolean }>
}

export interface PaymentMarksConfig {
  items: string[]
  placeholder?: boolean
}

export interface FreeShippingThreshold {
  amount: number
  currency: string
  placeholder?: boolean
}

export interface SiteHoliday {
  name: string
  date: string
  placeholder?: boolean
}

export interface OrderFaq {
  question: string
  answer: string
  placeholder?: boolean
}

export interface ShippingConfig {
  placeholder?: boolean
  currency: string
  free_shipping_threshold?: FreeShippingThreshold | null
  default_transit_days: { min: number; max: number }
  rates?: Record<string, { standard: number; currency: string; placeholder?: boolean }>
  transit_days: Record<string, Record<string, { min: number; max: number }>>
}

export interface SitePromoConfig {
  code: string
  text: string
  start: string
  end: string
  placeholder?: boolean
}

export interface BrandStoryConfig {
  heading: string
  body: string
  points?: string[]
  ctaLabel?: string
  ctaHref?: string
  placeholder?: boolean
}

export interface HomeSeasonalShortcutConfig {
  productType: string
  label: string
  href: string
}

export interface HomeThemedBlockConfig {
  id: string
  title: string
  subtitle: string
  linkLabel: string
  href: string
  leadProductHandle?: string
  tags: {
    recipient?: string[]
    occasion?: string[]
    interest?: string[]
    style?: string[]
    product_type?: string[]
  }
}

export interface HomeConfig {
  seasonalShortcuts: HomeSeasonalShortcutConfig[]
  themedBlocks: HomeThemedBlockConfig[]
}

export interface SiteData {
  countries: string[]
  timezone?: string | { value?: string; iana?: string; placeholder?: boolean }
  trust?: TrustItem[]
  trustStatements: TrustStatement[]
  seasonal: SeasonalConfig
  topics: TopicTile[]
  recipients: RecipientTile[]
  footerGroups: FooterLinkGroup[]
  paymentMarks: PaymentMarksConfig
  freeShippingThreshold?: FreeShippingThreshold | null
  returnsStatement?: {
    text: string
    placeholder?: boolean
  } | null
  returnsPolicy?: {
    linkLabel: string
    summary: string
    eligibilityLine: string
    windowDays: number
    href: string
    placeholder?: boolean
  } | null
  guarantee?: {
    title: string
    text: string
    href: string
    placeholder?: boolean
  } | null
  delivery?: {
    onTimeShare?: number | null
    premiumBenefit?: string | null
    placeholder?: boolean
  } | null
  payLater?: {
    installments: number
    minAmount: number
    maxAmount: number
    currency: string
    placeholder?: boolean
  } | null
  nonWorkingDays?: string[]
  workshopClosures?: Record<string, string[]>
  holidays?: SiteHoliday[]
  promo?: SitePromoConfig | null
  brandStory?: BrandStoryConfig | null
  orderFaqs?: OrderFaq[]
  support?: {
    replyTime: string
    placeholder?: boolean
  } | null
}

export interface TrendingChip {
  label: string
  href: string
}

export interface TrendingData {
  terms: string[]
  chips?: TrendingChip[]
}

let cachedData: {
  categories: CategoriesData
  facets: FacetsData
  site: SiteData
  home: HomeConfig
  shipping: ShippingConfig
  trending: TrendingData
  personalisedTypes: Record<string, boolean>
} | null = null

function getDataDir(): string {
  return resolve(process.cwd(), "../../data")
}

function readJsonFile<T>(filePath: string): T {
  return JSON.parse(readFileSync(filePath, "utf8")) as T
}

function loadPersonalisedTypes(dataDir: string): Record<string, boolean> {
  const result: Record<string, boolean> = {}
  const templatesDir = join(dataDir, "templates")
  try {
    for (const file of readdirSync(templatesDir)) {
      if (!file.endsWith(".json")) continue
      const tpl = readJsonFile<{
        product_type?: string
        personaliser_config?: { fields?: unknown[] }
      }>(join(templatesDir, file))
      if (tpl.product_type) {
        const fields = tpl.personaliser_config?.fields
        result[tpl.product_type] = Array.isArray(fields) && fields.length > 0
      }
    }
  } catch {
    // Fallback if templates directory cannot be read
  }
  return result
}

export function getCatalogSiteData() {
  if (cachedData) return cachedData
  const dataDir = getDataDir()
  cachedData = {
    categories: readJsonFile<CategoriesData>(join(dataDir, "categories.json")),
    facets: readJsonFile<FacetsData>(join(dataDir, "facets.json")),
    site: readJsonFile<SiteData>(join(dataDir, "site.json")),
    home: (() => {
      try {
        return readJsonFile<HomeConfig>(join(dataDir, "home.json"))
      } catch {
        return { seasonalShortcuts: [], themedBlocks: [] }
      }
    })(),
    shipping: readJsonFile<ShippingConfig>(join(dataDir, "shipping.json")),
    trending: readJsonFile<TrendingData>(join(dataDir, "trending.json")),
    personalisedTypes: loadPersonalisedTypes(dataDir),
  }
  return cachedData
}

export function resolveCategoryBySlug(slug: string):
  | { kind: "type"; group: CategoryGroup; type: CategoryType }
  | { kind: "group"; group: CategoryGroup }
  | null {
  const { categories } = getCatalogSiteData()
  const normalized = slug.trim().toLowerCase()
  for (const group of categories.groups) {
    if (group.slug.toLowerCase() === normalized) {
      return { kind: "group", group }
    }
    for (const item of group.types) {
      if (
        item.type.toLowerCase() === normalized ||
        item.slug.toLowerCase() === normalized
      ) {
        return { kind: "type", group, type: item }
      }
    }
  }
  return null
}

export function resolveExploreTopic(topic: string): {
  facetKey: "recipient" | "occasion" | "interest" | "style" | null
  value: string
} {
  const { facets } = getCatalogSiteData()
  const normalized = topic.trim().toLowerCase()
  const keys: Array<"recipient" | "occasion" | "interest" | "style"> = [
    "recipient",
    "occasion",
    "interest",
    "style",
  ]
  for (const key of keys) {
    if (facets[key].includes(normalized)) {
      return { facetKey: key, value: normalized }
    }
  }
  return { facetKey: null, value: normalized }
}

export function isSeasonalActive(seasonal: SeasonalConfig, now = new Date()): boolean {
  if (seasonal.evergreen) return true
  if (!seasonal.endDate) return false
  const end = new Date(seasonal.endDate)
  if (Number.isNaN(end.getTime())) return false
  return now.getTime() <= end.getTime()
}

export function getStoreTimezone(): string {
  const { site } = getCatalogSiteData()
  const raw = site.timezone
  if (typeof raw === "string" && raw.trim()) return raw.trim()
  if (raw && typeof raw === "object") {
    const tz = raw.value || raw.iana
    if (typeof tz === "string" && tz.trim()) return tz.trim()
  }
  return "America/Chicago"
}

export function getFreeShippingThresholdUsd(): number | null {
  const { shipping, site } = getCatalogSiteData()
  const fromShipping = shipping.free_shipping_threshold?.amount
  if (typeof fromShipping === "number" && Number.isFinite(fromShipping) && fromShipping > 0) {
    return fromShipping
  }
  const fromSite = site.freeShippingThreshold?.amount
  if (typeof fromSite === "number" && Number.isFinite(fromSite) && fromSite > 0) {
    return fromSite
  }
  return null
}
