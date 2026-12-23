import { formatPriceUsd } from "@/lib/filters"

export interface FreeShippingProgress {
  amount: number
  currency: string
  itemsAfterDiscount: number
  remaining: number
  qualified: boolean
  percent: number
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

/**
 * Single storefront calculation for the free-shipping progress banner in the cart
 * drawer, cart page, and checkout summary — always measured on subtotal AFTER
 * discounts, matching backend `quoteStandardShipping`.
 */
export function computeFreeShippingProgress(input: {
  subtotal: number
  discountTotal?: number | null
  thresholdAmount: number
  currency?: string | null
}): FreeShippingProgress | null {
  if (!Number.isFinite(input.thresholdAmount) || input.thresholdAmount <= 0) {
    return null
  }
  const subtotal = Number.isFinite(input.subtotal) ? Math.max(0, input.subtotal) : 0
  const discount =
    typeof input.discountTotal === "number" &&
    Number.isFinite(input.discountTotal) &&
    input.discountTotal > 0
      ? Math.min(input.discountTotal, subtotal)
      : 0
  const itemsAfterDiscount = round2(subtotal - discount)
  const amount = round2(input.thresholdAmount)
  const remaining = round2(Math.max(0, amount - itemsAfterDiscount))
  const qualified = itemsAfterDiscount >= amount
  const percent = amount > 0 ? Math.min(100, Math.round((itemsAfterDiscount / amount) * 100)) : 0
  return {
    amount,
    currency: (input.currency || "USD").trim().toUpperCase() || "USD",
    itemsAfterDiscount,
    remaining,
    qualified,
    percent,
  }
}

export function formatFreeShippingBannerMessage(progress: FreeShippingProgress): string {
  if (progress.qualified) {
    return `Your order qualifies for free standard shipping (${formatPriceUsd(progress.amount)} or more after discounts).`
  }
  return `Add ${formatPriceUsd(progress.remaining)} more for free standard shipping (${formatPriceUsd(progress.amount)} or more after discounts).`
}
