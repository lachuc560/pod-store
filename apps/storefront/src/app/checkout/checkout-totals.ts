/**
 * What the checkout summary shows for shipping and total.
 *
 * Before the shopper picks a delivery method, checkout shows the standard-shipping price,
 * labelled as an estimate, and adds it to the total, so the total never drops between cart
 * and checkout without a change by the shopper. The price comes from the session's standard
 * option first: the backend prices it with the same rule the cart estimate uses
 * (quoteStandardShipping, free at the threshold after discounts), and it follows changes made
 * at checkout such as a discount code. The cart's estimate is the fallback when the session
 * lists no standard option. Once a method is chosen, the real shipping amount is shown.
 */

export interface CheckoutTotalsInput {
  subtotal: number
  discount_total: number
  shipping_total: number
  tax_total: number
  total: number
}

export interface CheckoutShippingLike {
  code?: string
  name: string
  amount: number
}

export type CheckoutShippingDisplay =
  | { kind: "selected"; amount: number }
  | { kind: "estimate"; amount: number }
  | { kind: "unknown" }

export interface CheckoutDisplayTotals {
  shipping: CheckoutShippingDisplay
  /** Total to show. Includes the shipping estimate when no method is chosen yet. */
  total: number
  /** True while the total still contains an estimate. */
  totalIsEstimate: boolean
}

function isFiniteNonNegative(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n) && n >= 0
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

/** The standard option's price, when the session lists one. */
export function findStandardShippingAmount(
  options: ReadonlyArray<CheckoutShippingLike>
): number | null {
  const standard =
    options.find((o) => o.code === "standard") ||
    options.find((o) => o.code !== "premium" && !/premium|express|priority/i.test(o.name))
  return standard && isFiniteNonNegative(standard.amount) ? standard.amount : null
}

export function computeCheckoutDisplayTotals(input: {
  totals: CheckoutTotalsInput
  shippingSelected: boolean
  /** The estimate the cart showed (EnrichedCart.shipping_estimate). Fallback. */
  cartShippingEstimate: number | null
  /** The session's standard option price, computed by the backend for this cart. Preferred. */
  standardOptionAmount: number | null
}): CheckoutDisplayTotals {
  const { totals } = input
  if (input.shippingSelected) {
    return {
      shipping: { kind: "selected", amount: totals.shipping_total },
      total: totals.total,
      totalIsEstimate: false,
    }
  }

  const estimate = isFiniteNonNegative(input.standardOptionAmount)
    ? input.standardOptionAmount
    : isFiniteNonNegative(input.cartShippingEstimate)
      ? input.cartShippingEstimate
      : null

  if (estimate === null) {
    return { shipping: { kind: "unknown" }, total: totals.total, totalIsEstimate: true }
  }

  // The session total carries no shipping yet; replace whatever it holds with the estimate.
  const shippingInTotal = isFiniteNonNegative(totals.shipping_total) ? totals.shipping_total : 0
  return {
    shipping: { kind: "estimate", amount: estimate },
    total: round2(totals.total - shippingInTotal + estimate),
    totalIsEstimate: true,
  }
}
