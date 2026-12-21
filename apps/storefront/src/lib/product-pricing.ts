export function computeTierUnitPrice(basePrice: number, percentOff: number): number {
  return Number((Math.round(basePrice * (1 - percentOff / 100) * 100) / 100).toFixed(2))
}

export interface QuantityBreakTier {
  min_qty: number
  percent_off: number
}

export interface GroupLinePriceInput {
  unitPrice: number | null
  quantity: number
}

export interface ConfiguredTotalInput {
  unitPrice: number | null
  quantity: number
  groupItems?: GroupLinePriceInput[]
  quantityBreakTiers?: QuantityBreakTier[]
}

export interface ConfiguredTotalResult {
  totalQuantity: number
  activeTier: QuantityBreakTier | null
  effectiveUnitPrice: number | null
  configuredTotal: number | null
}

export function findActiveQuantityBreakTier(
  tiers: QuantityBreakTier[],
  totalQuantity: number
): QuantityBreakTier | null {
  let best: QuantityBreakTier | null = null
  for (const tier of tiers) {
    if (totalQuantity >= tier.min_qty && (!best || tier.min_qty > best.min_qty)) {
      best = tier
    }
  }
  return best
}

/**
 * Computes the single authoritative configured price and total used by both
 * the main buy area and the mobile sticky purchase bar.
 */
export function computeConfiguredTotal(input: ConfiguredTotalInput): ConfiguredTotalResult {
  const safeQty = Math.max(1, Math.floor(input.quantity || 1))
  const groupItems = input.groupItems || []
  const groupQty = groupItems.reduce(
    (sum, item) => sum + Math.max(0, Math.floor(item.quantity || 0)),
    0
  )
  const totalQuantity = safeQty + groupQty
  const activeTier = findActiveQuantityBreakTier(input.quantityBreakTiers || [], totalQuantity)

  if (input.unitPrice === null || !Number.isFinite(input.unitPrice)) {
    return {
      totalQuantity,
      activeTier,
      effectiveUnitPrice: null,
      configuredTotal: null,
    }
  }

  const effectiveUnitPrice = activeTier
    ? computeTierUnitPrice(input.unitPrice, activeTier.percent_off)
    : Number(input.unitPrice.toFixed(2))

  let total = effectiveUnitPrice * safeQty
  for (const item of groupItems) {
    const q = Math.max(0, Math.floor(item.quantity || 0))
    if (q === 0) continue
    const base = item.unitPrice !== null && Number.isFinite(item.unitPrice) ? item.unitPrice : input.unitPrice
    const unit = activeTier ? computeTierUnitPrice(base, activeTier.percent_off) : base
    total += unit * q
  }

  return {
    totalQuantity,
    activeTier,
    effectiveUnitPrice,
    configuredTotal: Number(total.toFixed(2)),
  }
}
