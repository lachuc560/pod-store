import { existsSync, readFileSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  refreshCartItemsWorkflow,
  refreshPaymentCollectionForCartWorkflow,
  updateTaxLinesWorkflow,
} from "@medusajs/medusa/core-flows"
import type { QueryGraphLike } from "./pagination"

export interface QuantityBreakTier {
  minQty: number
  percentOff: number
}

export interface ProductTypeQuantityBreaks {
  tiers: QuantityBreakTier[]
  placeholder: boolean
}

export interface PricingConfigFile {
  placeholder?: boolean
  currency?: string
  quantityBreaks?: Record<
    string,
    {
      placeholder?: boolean
      tiers?: QuantityBreakTier[]
    }
  >
}

export interface QuantityBreakQuoteTier {
  min_qty: number
  percent_off: number
  unit_price: number
}

export interface QuantityBreakQuote {
  base_unit_price: number
  unit_price: number
  percent_off: number
  min_qty_applied: number | null
  savings_per_unit: number
  placeholder: boolean
  tiers: QuantityBreakQuoteTier[]
}

function getDefaultDataDir(): string {
  const cwd = process.cwd()
  if (cwd.replace(/\\/g, "/").endsWith("apps/backend")) return resolve(cwd, "../../data")
  return resolve(cwd, "data")
}

let cachedPricing: { filePath: string; mtimeMs: number; data: PricingConfigFile } | null = null

export function clearPricingCache(): void {
  cachedPricing = null
}

export function loadPricingConfig(dataDir = getDefaultDataDir()): PricingConfigFile {
  const filePath = join(dataDir, "pricing.json")
  if (!existsSync(filePath)) {
    return { placeholder: false, currency: "USD", quantityBreaks: {} }
  }
  const mtimeMs = statSync(filePath).mtimeMs
  if (cachedPricing && cachedPricing.filePath === filePath && cachedPricing.mtimeMs === mtimeMs) {
    return cachedPricing.data
  }
  const parsed = JSON.parse(readFileSync(filePath, "utf8")) as PricingConfigFile
  cachedPricing = { filePath, mtimeMs, data: parsed }
  return parsed
}

export function getQuantityBreaksForProductType(
  productType: string | null | undefined,
  dataDir = getDefaultDataDir()
): ProductTypeQuantityBreaks | null {
  if (!productType) return null
  const cfg = loadPricingConfig(dataDir)
  const key = productType.trim().toLowerCase()
  const raw = cfg.quantityBreaks?.[key]
  if (!raw || !Array.isArray(raw.tiers) || raw.tiers.length === 0) return null

  const tiers = raw.tiers
    .filter(
      (t) =>
        Number.isInteger(t.minQty) &&
        t.minQty >= 2 &&
        typeof t.percentOff === "number" &&
        Number.isFinite(t.percentOff) &&
        t.percentOff > 0 &&
        t.percentOff < 90
    )
    .sort((a, b) => a.minQty - b.minQty)

  if (tiers.length === 0) return null
  return {
    tiers,
    placeholder: Boolean(raw.placeholder ?? cfg.placeholder),
  }
}

export function computeDiscountedUnitPrice(baseUnitPrice: number, percentOff: number): number {
  if (!Number.isFinite(baseUnitPrice) || baseUnitPrice <= 0) return 0
  if (!Number.isFinite(percentOff) || percentOff <= 0) {
    return Number(baseUnitPrice.toFixed(2))
  }
  return Number((Math.round(baseUnitPrice * (1 - percentOff / 100) * 100) / 100).toFixed(2))
}

export function computeQuantityBreakQuote(
  productType: string | null | undefined,
  baseUnitPrice: number,
  totalQuantity: number,
  dataDir = getDefaultDataDir()
): QuantityBreakQuote {
  const cleanBase = Number(baseUnitPrice.toFixed(2))
  const cfg = getQuantityBreaksForProductType(productType, dataDir)
  if (!cfg) {
    return {
      base_unit_price: cleanBase,
      unit_price: cleanBase,
      percent_off: 0,
      min_qty_applied: null,
      savings_per_unit: 0,
      placeholder: false,
      tiers: [],
    }
  }

  let applied: QuantityBreakTier | null = null
  for (const tier of cfg.tiers) {
    if (totalQuantity >= tier.minQty) {
      applied = tier
    }
  }

  const percentOff = applied?.percentOff ?? 0
  const unitPrice = computeDiscountedUnitPrice(cleanBase, percentOff)
  const savingsPerUnit = Number(Math.max(0, cleanBase - unitPrice).toFixed(2))

  return {
    base_unit_price: cleanBase,
    unit_price: unitPrice,
    percent_off: percentOff,
    min_qty_applied: applied?.minQty ?? null,
    savings_per_unit: savingsPerUnit,
    placeholder: cfg.placeholder,
    tiers: cfg.tiers.map((t) => ({
      min_qty: t.minQty,
      percent_off: t.percentOff,
      unit_price: computeDiscountedUnitPrice(cleanBase, t.percentOff),
    })),
  }
}

export interface CartRepriceInputLine {
  id: string
  product_id: string | null
  variant_id: string | null
  product_type: string | null
  quantity: number
  base_unit_price: number | null
  current_unit_price: number
  metadata: Record<string, unknown> | null
}

export interface CartLineRepriceUpdate {
  id: string
  unit_price: number
  compare_at_unit_price: number | null
  is_custom_price: boolean
  metadata: Record<string, unknown>
}

/**
 * Pure planner for server-authoritative quantity price breaks across a cart.
 * Groups all lines sharing the same `product_id` so both single lines (qty >= 2)
 * and multi-line group orders / personalised lines of the same product qualify.
 */
export function planCartQuantityBreakUpdates(
  lines: CartRepriceInputLine[],
  dataDir = getDefaultDataDir()
): CartLineRepriceUpdate[] {
  const qtyByProductId = new Map<string, number>()
  for (const line of lines) {
    if (!line.product_id || line.quantity <= 0) continue
    qtyByProductId.set(line.product_id, (qtyByProductId.get(line.product_id) ?? 0) + line.quantity)
  }

  const updates: CartLineRepriceUpdate[] = []
  for (const line of lines) {
    if (!line.product_id || line.base_unit_price === null || line.base_unit_price <= 0) continue
    const groupQty = qtyByProductId.get(line.product_id) ?? line.quantity
    const quote = computeQuantityBreakQuote(
      line.product_type,
      line.base_unit_price,
      groupQty,
      dataDir
    )

    const existingMeta = line.metadata ? { ...line.metadata } : {}
    const hasBreak = quote.percent_off > 0 && quote.unit_price < quote.base_unit_price
    const nextQtyBreakMeta = hasBreak
      ? {
          min_qty: quote.min_qty_applied,
          percent_off: quote.percent_off,
          base_unit_price: quote.base_unit_price,
          discounted_unit_price: quote.unit_price,
          group_quantity: groupQty,
        }
      : null

    const prevBreakStr = JSON.stringify(existingMeta._qty_break ?? null)
    const nextBreakStr = JSON.stringify(nextQtyBreakMeta)
    const priceChanged = Math.abs(Number(line.current_unit_price) - quote.unit_price) >= 0.005

    if (!priceChanged && prevBreakStr === nextBreakStr) {
      continue
    }

    if (nextQtyBreakMeta) {
      existingMeta._qty_break = nextQtyBreakMeta
    } else {
      delete existingMeta._qty_break
    }

    updates.push({
      id: line.id,
      unit_price: quote.unit_price,
      compare_at_unit_price: hasBreak ? quote.base_unit_price : null,
      is_custom_price: hasBreak,
      metadata: existingMeta,
    })
  }

  return updates
}

interface CartRepriceGraphRow {
  id: string
  currency_code?: string
  items?: Array<{
    id: string
    product_id?: string | null
    variant_id?: string | null
    quantity: number
    unit_price: number
    metadata?: Record<string, unknown> | null
  }>
}

interface VariantPricingGraphRow {
  id: string
  prices?: Array<{ amount: number; currency_code: string }>
  product?: {
    id: string
    pod_template?: {
      product_type?: string | null
    } | null
  } | null
}

/**
 * Medusa merges metadata on update (mergeMetadata in the internal service) and only
 * deletes a key whose new value is "". A plan without `_qty_break` must therefore send
 * `_qty_break: ""`, or the old break stays on the line. A stale `_qty_break` also stops
 * Medusa from merging a later add of the same variant into the line.
 */
export function toMetadataUpdate(planned: Record<string, unknown>): Record<string, unknown> {
  if (Object.prototype.hasOwnProperty.call(planned, "_qty_break")) return { ...planned }
  return { ...planned, _qty_break: "" }
}

export interface RepriceCartOptions {
  dataDir?: string
  /**
   * Re-run Medusa's cart refresh (promotions, shipping prices, payment amount) even when
   * no line price changed. Used before checkout reads totals and before completion, so a
   * cart left stale by an older code path is corrected.
   */
  refreshEvenIfUnchanged?: boolean
}

/**
 * Recomputes promotion adjustments, shipping method prices and the payment collection
 * from the cart as stored now. Quantity breaks change unit prices through the cart module
 * directly, which bypasses Medusa's own refresh; without this, a percentage promotion keeps
 * the amount it computed from the old unit price.
 */
export async function refreshCartTotalsAfterRepricing(
  container: Pick<MedusaContainer, "resolve">,
  cartId: string
): Promise<void> {
  await refreshCartItemsWorkflow(container as never).run({
    input: { cart_id: cartId },
  })
}

/**
 * Re-computes authoritative quantity price breaks for every line in a cart
 * strictly from Medusa's stored variant catalog prices and `data/pricing.json`.
 * Never trusts client-supplied unit prices. When a price changes, promotions,
 * shipping prices, tax lines and the payment amount are recomputed afterwards.
 */
export async function repriceCartQuantityBreaks(
  container: Pick<MedusaContainer, "resolve">,
  cartId: string,
  options: RepriceCartOptions = {}
): Promise<{ changed: boolean }> {
  const dataDir = options.dataDir ?? getDefaultDataDir()
  const refreshIfUnchanged = options.refreshEvenIfUnchanged === true
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
  const { data: carts } = await query.graph({
    entity: "cart",
    fields: [
      "id",
      "currency_code",
      "items.id",
      "items.product_id",
      "items.variant_id",
      "items.quantity",
      "items.unit_price",
      "items.metadata",
    ],
    filters: { id: cartId },
  })

  const cart = (carts as CartRepriceGraphRow[])[0]
  if (!cart) return { changed: false }
  if (!Array.isArray(cart.items) || cart.items.length === 0) {
    if (refreshIfUnchanged) await refreshCartTotalsAfterRepricing(container, cartId)
    return { changed: false }
  }

  const currency = (cart.currency_code || "usd").toLowerCase()
  const variantIds = [
    ...new Set(cart.items.map((li) => li.variant_id).filter((v): v is string => Boolean(v))),
  ]
  if (variantIds.length === 0) {
    if (refreshIfUnchanged) await refreshCartTotalsAfterRepricing(container, cartId)
    return { changed: false }
  }

  const { data: variants } = await query.graph({
    entity: "product_variant",
    fields: [
      "id",
      "prices.amount",
      "prices.currency_code",
      "product.id",
      "product.pod_template.product_type",
    ],
    filters: { id: variantIds },
  })

  const variantInfo = new Map<
    string,
    { basePrice: number | null; productId: string | null; productType: string | null }
  >()
  for (const v of variants as VariantPricingGraphRow[]) {
    const matchPrice = (v.prices || []).find((p) => p.currency_code.toLowerCase() === currency)
    const raw = matchPrice ? Number(matchPrice.amount) : Number.NaN
    variantInfo.set(v.id, {
      basePrice: Number.isFinite(raw) && raw > 0 ? Number(raw.toFixed(2)) : null,
      productId: v.product?.id ?? null,
      productType: v.product?.pod_template?.product_type ?? null,
    })
  }

  const inputLines: CartRepriceInputLine[] = cart.items.map((li) => {
    const info = li.variant_id ? variantInfo.get(li.variant_id) : undefined
    return {
      id: li.id,
      product_id: li.product_id ?? info?.productId ?? null,
      variant_id: li.variant_id ?? null,
      product_type: info?.productType ?? null,
      quantity: Number(li.quantity || 0),
      base_unit_price: info?.basePrice ?? null,
      current_unit_price: Number(li.unit_price || 0),
      metadata: li.metadata ?? null,
    }
  })

  const updates = planCartQuantityBreakUpdates(inputLines, dataDir)
  if (updates.length === 0) {
    if (refreshIfUnchanged) await refreshCartTotalsAfterRepricing(container, cartId)
    return { changed: false }
  }

  const cartModuleService = container.resolve(Modules.CART) as {
    updateLineItems: (
      lineId: string,
      data: Record<string, unknown>
    ) => Promise<unknown>
  }

  for (const upd of updates) {
    await cartModuleService.updateLineItems(upd.id, {
      unit_price: upd.unit_price,
      compare_at_unit_price: upd.compare_at_unit_price,
      is_custom_price: upd.is_custom_price,
      metadata: toMetadataUpdate(upd.metadata),
    })
  }

  try {
    await updateTaxLinesWorkflow(container as never).run({
      input: {
        cart_id: cartId,
        force_tax_calculation: true,
      },
    })
  } catch {
    // Cart may not have shipping address yet
  }

  // Promotions and shipping prices were computed from the old unit prices. Not optional:
  // if this fails the caller must not report fresh totals.
  await refreshCartTotalsAfterRepricing(container, cartId)

  try {
    await refreshPaymentCollectionForCartWorkflow(container as never).run({
      input: { cart_id: cartId },
    })
  } catch {
    // Cart may not have payment collection yet
  }
  return { changed: true }
}
