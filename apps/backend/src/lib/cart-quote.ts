import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, decorateCartTotals } from "@medusajs/framework/utils"
import type { QueryGraphLike } from "./pagination"
import { loadShippingTable } from "./delivery-estimate"

export interface BackendCartLineItem {
  id: string
  title: string
  subtitle?: string | null
  variant_id?: string | null
  variant_title?: string | null
  product_id?: string | null
  product_handle?: string | null
  thumbnail?: string | null
  quantity: number
  unit_price: number
  is_custom_price?: boolean | null
  subtotal?: number
  total?: number
  metadata?: Record<string, unknown> | null
}

export interface BackendCartRecord {
  id: string
  region_id?: string | null
  currency_code: string
  subtotal?: number
  item_subtotal?: number
  discount_subtotal?: number
  discount_total?: number
  shipping_total?: number
  total?: number
  promotions?: Array<{ code?: string | null } | null> | null
  shipping_address?: { country_code?: string | null } | null
  region?: {
    id: string
    currency_code: string
    countries?: Array<{ iso_2?: string }>
  } | null
  items?: BackendCartLineItem[]
}

export interface AuthoritativeCartTotals {
  country: string
  currency: string
  count: number
  subtotal: number
  /** Pre-tax amount taken off the items by applied promotion codes. */
  discount_total: number
  /** Promotion codes applied to the cart, as Medusa stores them. */
  promo_codes: string[]
  /** subtotal - discount_total: the basis for the free-shipping threshold. */
  items_after_discount: number
  shipping_estimate: number | null
  shipping_placeholder?: boolean
  free_shipping_threshold: {
    amount: number
    currency: string
    remaining: number
    qualified: boolean
    placeholder?: boolean
  } | null
  total_estimate: number
}

interface SiteFreeShippingConfig {
  freeShippingThreshold?: {
    amount: number
    currency: string
    placeholder?: boolean
  } | null
}

function getDefaultDataDir(): string {
  const cwd = process.cwd()
  if (cwd.replace(/\\/g, "/").endsWith("apps/backend")) return resolve(cwd, "../../data")
  return resolve(cwd, "data")
}

export interface FreeShippingThresholdConfig {
  amount: number
  currency: string
  placeholder: boolean
}

/** The free-shipping threshold the shop states in data/site.json, or null when none is set. */
export function loadFreeShippingThreshold(
  dataDir = getDefaultDataDir()
): FreeShippingThresholdConfig | null {
  const site = JSON.parse(readFileSync(join(dataDir, "site.json"), "utf8")) as SiteFreeShippingConfig
  const cfg = site.freeShippingThreshold
  if (!cfg || typeof cfg.amount !== "number" || !Number.isFinite(cfg.amount) || cfg.amount <= 0) {
    return null
  }
  if (typeof cfg.currency !== "string" || !cfg.currency.trim()) return null
  return {
    amount: cfg.amount,
    currency: cfg.currency.trim().toUpperCase(),
    placeholder: Boolean(cfg.placeholder),
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

export interface StandardShippingQuoteInput {
  /** Item subtotal after promotion discounts, before tax and shipping. */
  itemsAfterDiscount: number
  currency: string
  country: string
  itemCount: number
}

export interface StandardShippingQuote {
  /** What standard shipping costs for this cart. null when no rate exists for the destination. */
  amount: number | null
  /** True when the threshold is met and standard shipping is free. */
  free: boolean
  threshold: (FreeShippingThresholdConfig & { remaining: number; qualified: boolean }) | null
  /** Base standard rate from data/shipping.json before the threshold is applied. */
  base_rate: number | null
  rate_placeholder: boolean
}

/**
 * The ONE rule for what standard shipping costs. Used by the cart quote
 * (computeAuthoritativeCartTotals) and by the standard-shipping fulfillment
 * provider that prices the real checkout option, so the cart promise and the
 * amount charged can never disagree.
 *
 * Free when the item subtotal AFTER discounts (before tax and shipping) is at
 * or above data/site.json freeShippingThreshold in the same currency.
 */
export function quoteStandardShipping(
  input: StandardShippingQuoteInput,
  dataDir = getDefaultDataDir()
): StandardShippingQuote {
  const currency = (input.currency || "").trim().toUpperCase()
  const country = (input.country || "").trim().toUpperCase()
  const basis = Number.isFinite(input.itemsAfterDiscount)
    ? round2(Math.max(0, input.itemsAfterDiscount))
    : 0

  const cfg = loadFreeShippingThreshold(dataDir)
  const threshold =
    cfg && cfg.currency === currency
      ? {
          ...cfg,
          remaining: round2(Math.max(0, cfg.amount - basis)),
          qualified: basis >= cfg.amount,
        }
      : null

  const shippingTable = loadShippingTable(dataDir)
  const rateEntry = shippingTable.rates?.[country]
  const baseRate =
    rateEntry &&
    typeof rateEntry.standard === "number" &&
    Number.isFinite(rateEntry.standard) &&
    rateEntry.standard >= 0 &&
    (rateEntry.currency || "").toUpperCase() === currency
      ? round2(rateEntry.standard)
      : null
  const ratePlaceholder = Boolean(shippingTable.placeholder || rateEntry?.placeholder)

  if (input.itemCount <= 0) {
    return { amount: null, free: false, threshold, base_rate: baseRate, rate_placeholder: ratePlaceholder }
  }

  const free = baseRate !== null && Boolean(threshold?.qualified)
  return {
    amount: free ? 0 : baseRate,
    free,
    threshold,
    base_rate: baseRate,
    rate_placeholder: ratePlaceholder,
  }
}

function finiteOrNull(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val)) return val
  if (typeof val === "string" && val.trim() !== "" && Number.isFinite(Number(val))) {
    return Number(val)
  }
  return null
}

/** Pre-tax promotion discount on a cart record from Medusa's computed totals. */
export function readCartDiscount(cart: Pick<BackendCartRecord, "discount_subtotal" | "discount_total">): number {
  const raw = finiteOrNull(cart.discount_subtotal) ?? finiteOrNull(cart.discount_total) ?? 0
  return round2(Math.max(0, raw))
}

export function resolveCartCountryFromRegion(
  cart: BackendCartRecord,
  requestedCountry?: string | null
): string {
  const regionCountries = (cart.region?.countries || [])
    .map((c) => c.iso_2?.trim().toUpperCase())
    .filter((c): c is string => Boolean(c && /^[A-Z]{2}$/.test(c)))

  const req = requestedCountry?.trim().toUpperCase()
  if (req && /^[A-Z]{2}$/.test(req)) {
    if (regionCountries.length === 0 || regionCountries.includes(req)) {
      return req
    }
  }
  if (regionCountries.length > 0) {
    return regionCountries[0]
  }
  return "US"
}

export function computeAuthoritativeCartTotals(
  cart: BackendCartRecord,
  requestedCountry?: string | null,
  dataDir = getDefaultDataDir()
): AuthoritativeCartTotals {
  const currency = (cart.currency_code || "USD").toUpperCase()
  const country = resolveCartCountryFromRegion(cart, requestedCountry)
  const items = Array.isArray(cart.items) ? cart.items : []
  const count = items.reduce((sum, li) => sum + Number(li.quantity || 0), 0)

  // Authoritative subtotal directly from Medusa's backend cart totals
  const rawSubtotal =
    finiteOrNull(cart.item_subtotal) ??
    finiteOrNull(cart.subtotal) ??
    items.reduce(
      (sum, li) =>
        sum +
        (typeof li.subtotal === "number" && Number.isFinite(li.subtotal)
          ? li.subtotal
          : Number(li.unit_price || 0) * Number(li.quantity || 0)),
      0
    )
  const subtotal = Number(rawSubtotal.toFixed(2))
  const discountTotal = count > 0 ? Math.min(readCartDiscount(cart), subtotal) : 0
  const itemsAfterDiscount = round2(subtotal - discountTotal)
  const promoCodes = (Array.isArray(cart.promotions) ? cart.promotions : [])
    .map((p) => (p && typeof p.code === "string" ? p.code : ""))
    .filter((c) => c.length > 0)

  const quote = quoteStandardShipping(
    { itemsAfterDiscount, currency, country, itemCount: count },
    dataDir
  )

  const isProd = String(process.env.NODE_ENV || "").trim().toLowerCase() === "production"

  const freeShippingThreshold = quote.threshold
    ? {
        amount: quote.threshold.amount,
        currency: quote.threshold.currency,
        remaining: quote.threshold.remaining,
        qualified: quote.threshold.qualified,
        ...(isProd ? {} : { placeholder: quote.threshold.placeholder }),
      }
    : null

  const shippingEstimate = quote.amount
  const totalEstimate = Number((itemsAfterDiscount + (shippingEstimate ?? 0)).toFixed(2))

  return {
    country,
    currency,
    count,
    subtotal,
    discount_total: discountTotal,
    promo_codes: promoCodes,
    items_after_discount: itemsAfterDiscount,
    shipping_estimate: shippingEstimate,
    ...(isProd ? {} : { shipping_placeholder: quote.rate_placeholder }),
    free_shipping_threshold: freeShippingThreshold,
    total_estimate: totalEstimate,
  }
}

/**
 * Fields Medusa needs to compute promotion discount totals. query.graph does not load
 * line adjustments on its own, so discount_subtotal would read as 0 without them.
 */
const DISCOUNT_SOURCE_FIELDS = [
  "items.is_tax_inclusive",
  "items.adjustments.id",
  "items.adjustments.amount",
  "items.adjustments.is_tax_inclusive",
  "items.tax_lines.id",
  "items.tax_lines.rate",
  "items.tax_lines.code",
] as const

function bigNumberToFinite(val: unknown): number | null {
  const direct = finiteOrNull(val)
  if (direct !== null) return direct
  if (val && typeof val === "object" && "numeric" in val) {
    return finiteOrNull((val as { numeric?: unknown }).numeric)
  }
  return null
}

/**
 * Computes the cart's pre-tax promotion discount with Medusa's own totals code, then
 * returns the record without the adjustment and tax-line detail it needed for that.
 */
function attachComputedDiscount(raw: Record<string, unknown>): BackendCartRecord {
  // decorateCartTotals writes onto the objects it gets; give it shallow copies so the
  // record returned below keeps Medusa's stored values (structuredClone would drop the
  // BigNumber prototypes on raw_* fields).
  const copy: Record<string, unknown> = {
    ...raw,
    items: Array.isArray(raw.items)
      ? (raw.items as Array<Record<string, unknown>>).map((li) => ({
          ...li,
          adjustments: Array.isArray(li.adjustments)
            ? (li.adjustments as Array<Record<string, unknown>>).map((a) => ({ ...a }))
            : li.adjustments,
          tax_lines: Array.isArray(li.tax_lines)
            ? (li.tax_lines as Array<Record<string, unknown>>).map((t) => ({ ...t }))
            : li.tax_lines,
        }))
      : raw.items,
  }
  const decorated = decorateCartTotals(copy as never, {
    includeTaxes: true,
  }) as unknown as Record<string, unknown>
  const discountSubtotal = bigNumberToFinite(decorated.discount_subtotal)
  const items = Array.isArray(raw.items)
    ? (raw.items as Array<Record<string, unknown>>).map((li) => {
        const { adjustments: _a, tax_lines: _t, is_tax_inclusive: _i, ...rest } = li
        return rest
      })
    : raw.items
  return {
    ...(raw as unknown as BackendCartRecord),
    items: items as BackendCartRecord["items"],
    discount_subtotal: discountSubtotal ?? 0,
  }
}

export async function retrieveBackendCartWithTotals(
  container: Pick<MedusaContainer, "resolve">,
  cartId: string,
  requestedCountry?: string | null
): Promise<{ cart: BackendCartRecord; totals: AuthoritativeCartTotals } | null> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
  const { data } = await query.graph({
    entity: "cart",
    fields: [
      "id",
      "region_id",
      "currency_code",
      "subtotal",
      "item_subtotal",
      "discount_subtotal",
      "discount_total",
      "shipping_total",
      "total",
      "promotions.code",
      "region.id",
      "region.currency_code",
      "region.countries.iso_2",
      "items.id",
      "items.title",
      "items.subtitle",
      "items.variant_id",
      "items.variant_title",
      "items.product_id",
      "items.product_handle",
      "items.thumbnail",
      "items.quantity",
      "items.unit_price",
      "items.is_custom_price",
      "items.subtotal",
      "items.total",
      "items.metadata",
      ...DISCOUNT_SOURCE_FIELDS,
    ],
    filters: { id: cartId },
  })

  const raw = (data as Array<Record<string, unknown>>)[0]
  if (!raw) return null
  const cart = attachComputedDiscount(raw)

  const totals = computeAuthoritativeCartTotals(cart, requestedCountry)
  return { cart, totals }
}

/**
 * Reads the inputs of quoteStandardShipping for a stored cart: item subtotal after
 * promotion discounts (pre-tax), currency, destination country and item count.
 * The destination is the shipping address when set, else the cart region's country.
 */
export async function loadStandardShippingInput(
  container: Pick<MedusaContainer, "resolve">,
  cartId: string
): Promise<StandardShippingQuoteInput | null> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
  const { data } = await query.graph({
    entity: "cart",
    fields: [
      "id",
      "currency_code",
      "item_subtotal",
      "subtotal",
      "discount_subtotal",
      "discount_total",
      "region.id",
      "region.currency_code",
      "region.countries.iso_2",
      "shipping_address.country_code",
      "items.id",
      "items.quantity",
      "items.unit_price",
      "items.subtotal",
      ...DISCOUNT_SOURCE_FIELDS,
    ],
    filters: { id: cartId },
  })
  const raw = (data as Array<Record<string, unknown>>)[0]
  if (!raw) return null
  const cart = attachComputedDiscount(raw)
  const totals = computeAuthoritativeCartTotals(cart, cart.shipping_address?.country_code ?? null)
  return {
    itemsAfterDiscount: totals.items_after_discount,
    currency: totals.currency,
    country: totals.country,
    itemCount: totals.count,
  }
}
