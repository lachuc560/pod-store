import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, decorateCartTotals } from "@medusajs/framework/utils"
import { listShippingOptionsForCartWithPricingWorkflow } from "@medusajs/medusa/core-flows"
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { buildVariantKey } from "./catalog-data"
import {
  computeDeliveryEstimate,
  inferShippingMethodCode,
  loadShippingTable,
} from "./delivery-estimate"
import type { QueryGraphLike } from "./pagination"
import {
  listEnabledPaymentProviders,
  type EnabledPaymentProviderSummary,
} from "./payment-config"
import {
  collapseSpaces,
  normalizeUsCity,
  normalizeUsStateCode,
  normalizeUsZip,
  validateUsCity,
  validateUsPhone,
  validateUsStreetAddress,
  validateUsZipForState,
} from "./us-address"
import { POD_MODULE } from "../modules/pod"
import type PodModuleService from "../modules/pod/service"

export const SAFE_CART_ID_RE = /^cart_[a-zA-Z0-9]{10,64}$/
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
export const US_POSTAL_RE = /^\d{5}(-\d{4})?$/

export const US_STATE_CODES = new Set([
  "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "DC", "FL",
  "GA", "HI", "ID", "IL", "IN", "IA", "KS", "KY", "LA", "ME",
  "MD", "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH",
  "NJ", "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA", "RI",
  "SC", "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV", "WI",
  "WY",
])

const FORBIDDEN_CARD_FIELDS = new Set([
  "card_number",
  "cardnumber",
  "pan",
  "cvc",
  "cvv",
  "security_code",
  "securitycode",
  "exp_month",
  "expmonth",
  "exp_year",
  "expyear",
  "expiry",
])

/** True when the total moved by a cent or more between what was shown and what would be charged. */
export function totalsChangedForReview(shownTotal: number, recomputedTotal: number): boolean {
  if (!Number.isFinite(shownTotal) || !Number.isFinite(recomputedTotal)) return true
  return Math.abs(Math.round(shownTotal * 100) - Math.round(recomputedTotal * 100)) >= 1
}

/**
 * Recursively detects if a client payload attempts to transmit raw card data to our server.
 */
export function containsRawCardFields(obj: unknown, depth = 0): boolean {
  if (!obj || typeof obj !== "object" || depth > 5) return false
  if (Array.isArray(obj)) {
    return obj.some((entry) => containsRawCardFields(entry, depth + 1))
  }
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const normalized = k.toLowerCase().replace(/[\s-]+/g, "_")
    if (FORBIDDEN_CARD_FIELDS.has(normalized)) return true
    if (v && typeof v === "object" && containsRawCardFields(v, depth + 1)) {
      return true
    }
  }
  return false
}

export interface ContactAddressInput {
  email: string
  marketing_consent: boolean
  shipping_address: {
    first_name: string
    last_name: string
    address_1: string
    address_2?: string
    city: string
    province: string
    postal_code: string
    country_code: string
    phone?: string
  }
}

export interface ContactAddressValidation {
  valid: boolean
  errors: Record<string, string>
  normalized?: ContactAddressInput
}

export function validateContactAddressInput(raw: unknown): ContactAddressValidation {
  const errors: Record<string, string> = {}
  const body = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>
  const addr = (
    body.shipping_address && typeof body.shipping_address === "object"
      ? body.shipping_address
      : {}
  ) as Record<string, unknown>

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : ""
  if (!email) {
    errors.email = "Enter your email address for order updates."
  } else if (email.length > 254 || !EMAIL_RE.test(email)) {
    errors.email = "Enter a valid email address."
  }

  const firstName = typeof addr.first_name === "string" ? collapseSpaces(addr.first_name) : ""
  if (!firstName) errors.first_name = "Enter a first name."
  else if (firstName.length > 80) errors.first_name = "First name is too long."

  const lastName = typeof addr.last_name === "string" ? collapseSpaces(addr.last_name) : ""
  if (!lastName) errors.last_name = "Enter a last name."
  else if (lastName.length > 80) errors.last_name = "Last name is too long."

  const countryCode =
    typeof addr.country_code === "string" && addr.country_code.trim()
      ? addr.country_code.trim().toLowerCase()
      : "us"

  const rawAddress1 = typeof addr.address_1 === "string" ? collapseSpaces(addr.address_1) : ""
  if (countryCode === "us") {
    const addrErr = validateUsStreetAddress(rawAddress1)
    if (addrErr) errors.address_1 = addrErr
  } else if (!rawAddress1) {
    errors.address_1 = "Enter a street address."
  } else if (rawAddress1.length > 160) {
    errors.address_1 = "Street address is too long."
  }

  const address2 = typeof addr.address_2 === "string" ? collapseSpaces(addr.address_2).slice(0, 120) : ""

  const cityInput = typeof addr.city === "string" ? addr.city : ""
  const rawCity = countryCode === "us" ? normalizeUsCity(cityInput) : collapseSpaces(cityInput)
  if (countryCode === "us") {
    const cityErr = validateUsCity(rawCity)
    if (cityErr) errors.city = cityErr
  } else if (!rawCity) {
    errors.city = "Enter a city."
  } else if (rawCity.length > 100) {
    errors.city = "City name is too long."
  }

  const rawProvince = typeof addr.province === "string" ? addr.province : ""
  const normalizedUsState = countryCode === "us" ? normalizeUsStateCode(rawProvince) : null
  const provinceCode =
    countryCode === "us"
      ? normalizedUsState || ""
      : rawProvince.trim().toUpperCase().replace(/^US-/, "")
  if (countryCode === "us") {
    if (!normalizedUsState) {
      errors.province = "Select a US state."
    }
  } else if (!provinceCode) {
    errors.province = "Enter a state or province."
  }

  const rawPostal = typeof addr.postal_code === "string" ? addr.postal_code : ""
  const postalCode = countryCode === "us" ? normalizeUsZip(rawPostal) : rawPostal.trim()
  if (countryCode === "us") {
    const zipErr = validateUsZipForState(postalCode, normalizedUsState)
    if (zipErr) errors.postal_code = zipErr
  } else if (!postalCode) {
    errors.postal_code = "Enter a ZIP or postal code."
  }

  const phone = typeof addr.phone === "string" ? addr.phone.trim().slice(0, 40) : ""
  if (countryCode === "us" && phone) {
    const phoneErr = validateUsPhone(phone)
    if (phoneErr) errors.phone = phoneErr
  }

  if (Object.keys(errors).length > 0) {
    return { valid: false, errors }
  }

  // Medusa US tax province matching uses ISO-3166-2 format like `us-ca`
  const medusaProvince = countryCode === "us" ? `us-${provinceCode.toLowerCase()}` : provinceCode

  return {
    valid: true,
    errors: {},
    normalized: {
      email,
      marketing_consent: body.marketing_consent === true,
      shipping_address: {
        first_name: firstName,
        last_name: lastName,
        address_1: rawAddress1,
        address_2: address2 || undefined,
        city: rawCity,
        province: medusaProvince,
        postal_code: postalCode,
        country_code: countryCode,
        phone: phone || undefined,
      },
    },
  }
}

export interface CheckoutShippingOptionDTO {
  id: string
  code?: "standard" | "premium"
  name: string
  amount: number
  currency: string
  estimate_label: string | null
  arrival_start: string | null
  arrival_end: string | null
  placeholder?: boolean
}

/**
 * Cheapest first, standard before premium on a tie. Medusa lists fixed-price options before
 * calculated ones, so once standard shipping became calculated (free over the threshold) the
 * checkout pre-selected Premium. The storefront selects the first option by default.
 */
export function sortShippingOptionsForDisplay<T extends { amount: number; code?: string }>(
  options: T[]
): T[] {
  const rank = (o: T) => (o.code === "standard" ? 0 : o.code === "premium" ? 2 : 1)
  return [...options].sort((a, b) => a.amount - b.amount || rank(a) - rank(b))
}

export interface CheckoutSessionDTO {
  cart_id: string
  region_id: string | null
  currency: string
  email: string | null
  preferred_shipping_code?: "standard" | "premium" | null
  shipping_address: {
    first_name: string
    last_name: string
    address_1: string
    address_2: string
    city: string
    province: string
    postal_code: string
    country_code: string
    phone: string
  } | null
  selected_shipping_option_id: string | null
  shipping_options: CheckoutShippingOptionDTO[]
  payment_providers: EnabledPaymentProviderSummary[]
  payment_collection_id: string | null
  active_payment_session: {
    id: string
    provider_id: string
    status: string
    amount: number
  } | null
  promo_codes: string[]
  totals: {
    subtotal: number
    discount_total: number
    shipping_total: number
    tax_total: number
    total: number
    tax_placeholder?: boolean
    shipping_placeholder?: boolean
  }
  site_statements: {
    returns: { text: string; placeholder?: boolean } | null
    delivery_note: { text: string; placeholder?: boolean } | null
    free_shipping_threshold: { amount: number; currency: string; placeholder?: boolean } | null
  }
  item_count: number
}

function resolveDataDir(): string {
  const cwd = process.cwd()
  if (cwd.replace(/\\/g, "/").endsWith("apps/backend")) return resolve(cwd, "../../data")
  return resolve(cwd, "data")
}

function formatShortDate(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`)
  if (Number.isNaN(d.getTime())) return iso
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(d)
}

function loadCheckoutSiteStatements(): CheckoutSessionDTO["site_statements"] {
  try {
    const raw = JSON.parse(readFileSync(join(resolveDataDir(), "site.json"), "utf8")) as {
      returnsStatement?: { text?: string; placeholder?: boolean }
      freeShippingThreshold?: { amount?: number; currency?: string; placeholder?: boolean }
      orderFaqs?: Array<{ question?: string; answer?: string; placeholder?: boolean }>
    }
    const deliveryFaq = (raw.orderFaqs || []).find((f) =>
      (f.question || "").toLowerCase().includes("production and shipping")
    )
    return {
      returns: raw.returnsStatement?.text
        ? {
            text: raw.returnsStatement.text,
            placeholder: Boolean(raw.returnsStatement.placeholder),
          }
        : null,
      delivery_note: deliveryFaq?.answer
        ? {
            text: deliveryFaq.answer,
            placeholder: Boolean(deliveryFaq.placeholder),
          }
        : null,
      free_shipping_threshold:
        raw.freeShippingThreshold && typeof raw.freeShippingThreshold.amount === "number"
          ? {
              amount: raw.freeShippingThreshold.amount,
              currency: raw.freeShippingThreshold.currency || "USD",
              placeholder: Boolean(raw.freeShippingThreshold.placeholder),
            }
          : null,
    }
  } catch {
    return { returns: null, delivery_note: null, free_shipping_threshold: null }
  }
}

function loadTaxPlaceholder(): boolean {
  try {
    const raw = JSON.parse(readFileSync(join(resolveDataDir(), "tax.json"), "utf8")) as {
      placeholder?: boolean
    }
    return Boolean(raw.placeholder)
  } catch {
    return true
  }
}

export async function computeCartDeliveryWindow(
  container: Pick<MedusaContainer, "resolve">,
  variantIds: string[],
  destinationCountry = "US",
  methodCode: "standard" | "premium" = "standard"
): Promise<{
  arrival_start: string
  arrival_end: string
  estimate_label: string
  placeholder: boolean
} | null> {
  if (variantIds.length === 0) return null
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
  const podService = container.resolve(POD_MODULE) as PodModuleService

  const { data: variants } = await query.graph({
    entity: "product_variant",
    fields: ["id", "options.value", "options.option.title", "product.pod_template.handle"],
    filters: { id: [...new Set(variantIds)] },
  })

  let earliestStart: string | null = null
  let latestEnd: string | null = null
  let anyPlaceholder = false

  for (const v of variants as Array<{
    id: string
    options?: Array<{ value: string; option?: { title?: string } }>
    product?: { pod_template?: { handle?: string } | null } | null
  }>) {
    const templateHandle = v.product?.pod_template?.handle
    if (!templateHandle) continue
    const optionMap: Record<string, string> = {}
    for (const ov of v.options || []) {
      if (ov.option?.title) optionMap[ov.option.title] = ov.value
    }
    const variantKey = buildVariantKey(optionMap)
    const source = await podService.selectSupplySource({
      templateHandle,
      variantKey,
      destinationCountry,
    })
    if (!source) continue
    const est = computeDeliveryEstimate({
      shipFrom: source.ship_from_country,
      destinationCountry,
      productionDaysMin: source.production_days_min,
      productionDaysMax: source.production_days_max,
      sourcePlaceholder: source.placeholder,
    })
    if (!est) continue
    const methodEst = est.options?.find((o) => o.code === methodCode)
    const arrivalDates = methodEst ? methodEst.arrival_dates : est.arrival_dates
    anyPlaceholder = anyPlaceholder || est.placeholder
    if (!earliestStart || arrivalDates.start > earliestStart) {
      earliestStart = arrivalDates.start
    }
    if (!latestEnd || arrivalDates.end > latestEnd) {
      latestEnd = arrivalDates.end
    }
  }

  if (!earliestStart || !latestEnd) return null
  return {
    arrival_start: earliestStart,
    arrival_end: latestEnd,
    estimate_label: `Estimated arrival ${formatShortDate(earliestStart)} - ${formatShortDate(latestEnd)}`,
    placeholder: anyPlaceholder,
  }
}

export async function loadCheckoutSession(
  container: Pick<MedusaContainer, "resolve">,
  cartId: string
): Promise<CheckoutSessionDTO | null> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
  const { data } = await query.graph({
    entity: "cart",
    fields: [
      "id",
      "region_id",
      "region.automatic_taxes",
      "currency_code",
      "email",
      "subtotal",
      "item_subtotal",
      "item_total",
      "item_tax_total",
      "discount_subtotal",
      "discount_total",
      "shipping_subtotal",
      "shipping_total",
      "shipping_tax_total",
      "tax_total",
      "total",
      "metadata",
      "shipping_address.first_name",
      "shipping_address.last_name",
      "shipping_address.address_1",
      "shipping_address.address_2",
      "shipping_address.city",
      "shipping_address.province",
      "shipping_address.postal_code",
      "shipping_address.country_code",
      "shipping_address.phone",
      "shipping_methods.id",
      "shipping_methods.shipping_option_id",
      "shipping_methods.name",
      "shipping_methods.amount",
      "shipping_methods.is_tax_inclusive",
      "shipping_methods.tax_lines.id",
      "shipping_methods.tax_lines.rate",
      "shipping_methods.tax_lines.code",
      "shipping_methods.adjustments.id",
      "shipping_methods.adjustments.amount",
      "promotions.id",
      "promotions.code",
      "payment_collection.id",
      "payment_collection.amount",
      "payment_collection.payment_sessions.id",
      "payment_collection.payment_sessions.provider_id",
      "payment_collection.payment_sessions.status",
      "payment_collection.payment_sessions.amount",
      "items.id",
      "items.variant_id",
      "items.quantity",
      "items.unit_price",
      "items.is_tax_inclusive",
      "items.subtotal",
      "items.total",
      "items.tax_lines.id",
      "items.tax_lines.rate",
      "items.tax_lines.code",
      "items.adjustments.id",
      "items.adjustments.amount",
      "items.metadata",
    ],
    filters: { id: cartId },
  })

  const rawCart = (data as Array<Record<string, unknown>>)[0]
  if (!rawCart) return null

  const cart = decorateCartTotals(rawCart as never, {
    includeTaxes: true,
  }) as unknown as Record<string, unknown>

  const items = Array.isArray(cart.items)
    ? (cart.items as Array<{
        id: string
        variant_id?: string | null
        quantity?: number
        unit_price?: number
        subtotal?: number
        total?: number
      }>)
    : []

  const itemCount = items.reduce((s, li) => s + Number(li.quantity || 0), 0)
  const currency = String(cart.currency_code || "usd").toUpperCase()
  const rawAddr = cart.shipping_address as Record<string, string | null> | null
  const destinationCountry = rawAddr?.country_code?.trim().toUpperCase() || "US"

  const variantIds = items
    .map((i) => i.variant_id)
    .filter((id): id is string => typeof id === "string" && id.length > 0)
  const [standardWindow, premiumWindow] = await Promise.all([
    computeCartDeliveryWindow(container, variantIds, destinationCountry, "standard"),
    computeCartDeliveryWindow(container, variantIds, destinationCountry, "premium"),
  ])

  const shippingTable = loadShippingTable()
  const enabledMethodCodes = new Set(
    (shippingTable.methods || []).map((m) => m.code)
  )
  const destRates = shippingTable.rates?.[destinationCountry]
  const isMethodEnabled = (code: "standard" | "premium"): boolean => {
    if (enabledMethodCodes.size > 0 && !enabledMethodCodes.has(code)) return false
    if (code === "premium") {
      return Boolean(
        destRates &&
          typeof destRates.premium === "number" &&
          Number.isFinite(destRates.premium)
      )
    }
    return true
  }

  let shippingOptions: CheckoutShippingOptionDTO[] = []
  if (itemCount > 0) {
    try {
      const { result } = await listShippingOptionsForCartWithPricingWorkflow(
        container as MedusaContainer
      ).run({
        input: {
          cart_id: cartId,
          is_return: false,
        },
      })
      shippingOptions = (
        result as Array<{
          id: string
          name: string
          amount?: number
          calculated_price?: { calculated_amount?: number }
        }>
      )
        .filter((opt) => isMethodEnabled(inferShippingMethodCode(opt.name)))
        .map((opt) => {
          const amt =
            typeof opt.calculated_price?.calculated_amount === "number"
              ? opt.calculated_price.calculated_amount
              : typeof opt.amount === "number"
                ? opt.amount
                : 0
          const code = inferShippingMethodCode(opt.name)
          const deliveryWindow = code === "premium" ? (premiumWindow ?? standardWindow) : standardWindow
          return {
            id: opt.id,
            code,
            name: opt.name,
            amount: Number(amt.toFixed(2)),
            currency,
            estimate_label: deliveryWindow?.estimate_label ?? null,
            arrival_start: deliveryWindow?.arrival_start ?? null,
            arrival_end: deliveryWindow?.arrival_end ?? null,
            placeholder: Boolean(deliveryWindow?.placeholder ?? true),
          }
        })
    } catch {
      shippingOptions = []
    }
  }

  const shippingMethods = Array.isArray(cart.shipping_methods)
    ? (cart.shipping_methods as Array<{ shipping_option_id?: string | null }>)
    : []
  const selectedShippingOptionId =
    shippingMethods[shippingMethods.length - 1]?.shipping_option_id ?? null

  const paymentCollection = cart.payment_collection as {
    id?: string
    payment_sessions?: Array<{
      id: string
      provider_id: string
      status: string
      amount: number
    }>
  } | null
  const activeSession =
    paymentCollection?.payment_sessions?.find((s) => s.status !== "canceled") ?? null

  const promoCodes = Array.isArray(cart.promotions)
    ? (cart.promotions as Array<{ code?: string | null }>)
        .map((p) => p.code)
        .filter((c): c is string => Boolean(c))
    : []

  const rawProvince = rawAddr?.province || ""
  const displayProvince = rawProvince.toLowerCase().startsWith("us-")
    ? rawProvince.slice(3).toUpperCase()
    : rawProvince.toUpperCase()

  const toFiniteNum = (val: unknown): number | null => {
    if (typeof val === "number" && Number.isFinite(val)) return val
    if (typeof val === "string" && val.trim() !== "") {
      const n = Number(val)
      if (Number.isFinite(n)) return n
    }
    if (typeof val === "object" && val !== null) {
      if ("numeric" in val && typeof (val as { numeric?: unknown }).numeric === "number") {
        const n = (val as { numeric: number }).numeric
        if (Number.isFinite(n)) return n
      }
      const n = Number(val)
      if (Number.isFinite(n)) return n
    }
    return null
  }

  const lineSum = items.reduce(
    (sum, li) => sum + Number(li.unit_price || 0) * Number(li.quantity || 0),
    0
  )
  const rawSubtotal =
    toFiniteNum(cart.item_subtotal) ?? toFiniteNum(cart.subtotal) ?? lineSum
  const subtotal = Number(rawSubtotal.toFixed(2))
  const discountTotal = Number(
    (toFiniteNum(cart.discount_subtotal) ?? toFiniteNum(cart.discount_total) ?? 0).toFixed(2)
  )
  const shippingTotal = Number(
    (toFiniteNum(cart.shipping_subtotal) ?? toFiniteNum(cart.shipping_total) ?? 0).toFixed(2)
  )
  const taxTotal = Number((toFiniteNum(cart.tax_total) ?? 0).toFixed(2))
  const rawTotal = toFiniteNum(cart.total)
  const total = Number(
    (rawTotal !== null
      ? rawTotal
      : Math.max(0, subtotal - discountTotal + shippingTotal + taxTotal)
    ).toFixed(2)
  )

  const isProd = String(process.env.NODE_ENV || "").trim().toLowerCase() === "production"
  const rawStatements = loadCheckoutSiteStatements()
  const sanitizedStatements = isProd
    ? {
        returns: rawStatements.returns ? { text: rawStatements.returns.text } : null,
        delivery_note: rawStatements.delivery_note ? { text: rawStatements.delivery_note.text } : null,
        free_shipping_threshold: rawStatements.free_shipping_threshold
          ? {
              amount: rawStatements.free_shipping_threshold.amount,
              currency: rawStatements.free_shipping_threshold.currency,
            }
          : null,
      }
    : rawStatements

  const sanitizedShippingOptions: CheckoutShippingOptionDTO[] = sortShippingOptionsForDisplay(
    isProd ? shippingOptions.map(({ placeholder: _omit, ...rest }) => rest) : shippingOptions
  )

  const rawCartMeta = (cart.metadata && typeof cart.metadata === "object"
    ? cart.metadata
    : {}) as Record<string, unknown>
  const preferredShippingCode =
    rawCartMeta.preferred_shipping_code === "premium" ||
    rawCartMeta.preferred_shipping_code === "standard"
      ? rawCartMeta.preferred_shipping_code
      : null

  return {
    cart_id: String(cart.id),
    region_id: typeof cart.region_id === "string" ? cart.region_id : null,
    currency,
    email: typeof cart.email === "string" ? cart.email : null,
    preferred_shipping_code: preferredShippingCode,
    shipping_address: rawAddr?.address_1
      ? {
          first_name: rawAddr.first_name || "",
          last_name: rawAddr.last_name || "",
          address_1: rawAddr.address_1 || "",
          address_2: rawAddr.address_2 || "",
          city: rawAddr.city || "",
          province: displayProvince,
          postal_code: rawAddr.postal_code || "",
          country_code: (rawAddr.country_code || "us").toUpperCase(),
          phone: rawAddr.phone || "",
        }
      : null,
    selected_shipping_option_id: selectedShippingOptionId,
    shipping_options: sanitizedShippingOptions,
    payment_providers: listEnabledPaymentProviders(process.env),
    payment_collection_id: paymentCollection?.id ?? null,
    active_payment_session: activeSession
      ? {
          id: activeSession.id,
          provider_id: activeSession.provider_id,
          status: activeSession.status,
          amount: Number(activeSession.amount || 0),
        }
      : null,
    promo_codes: promoCodes,
    totals: isProd
      ? {
          subtotal,
          discount_total: discountTotal,
          shipping_total: shippingTotal,
          tax_total: taxTotal,
          total,
        }
      : {
          subtotal,
          discount_total: discountTotal,
          shipping_total: shippingTotal,
          tax_total: taxTotal,
          total,
          tax_placeholder: loadTaxPlaceholder(),
          shipping_placeholder: true,
        },
    site_statements: sanitizedStatements,
    item_count: itemCount,
  }
}
