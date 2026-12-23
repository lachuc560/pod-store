import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { beforeEach, describe, expect, it, vi } from "vitest"

const calls: string[] = []
const refreshRun = vi.fn(async (_args: unknown) => {
  calls.push("refreshCartItems")
})
const taxRun = vi.fn(async (_args: unknown) => {
  calls.push("updateTaxLines")
})
const paymentRun = vi.fn(async (_args: unknown) => {
  calls.push("refreshPaymentCollection")
})

vi.mock("@medusajs/medusa/core-flows", () => ({
  refreshCartItemsWorkflow: () => ({ run: refreshRun }),
  updateTaxLinesWorkflow: () => ({ run: taxRun }),
  refreshPaymentCollectionForCartWorkflow: () => ({ run: paymentRun }),
}))

import {
  computeAuthoritativeCartTotals,
  quoteStandardShipping,
  readCartDiscount,
} from "../cart-quote"
import { repriceCartQuantityBreaks, toMetadataUpdate } from "../quantity-breaks"
import PodStandardShippingProviderService, {
  POD_SHIPPING_CONTEXT_KEY,
  readStandardShippingInput,
} from "../../modules/pod-shipping/service"
import { findMergedQuantityOverCap } from "../qty-line-cap"
import { totalsChangedForReview } from "../checkout-helpers"

function makeDataDir(opts: { threshold?: number | null; standard?: number } = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "pod-money-"))
  const threshold = opts.threshold === undefined ? 75 : opts.threshold
  writeFileSync(
    join(dir, "site.json"),
    JSON.stringify(
      threshold === null
        ? {}
        : { freeShippingThreshold: { amount: threshold, currency: "USD", placeholder: true } }
    )
  )
  writeFileSync(
    join(dir, "shipping.json"),
    JSON.stringify({
      placeholder: true,
      currency: "USD",
      rates: { US: { standard: opts.standard ?? 5.95, premium: 12.95, currency: "USD" } },
    })
  )
  writeFileSync(
    join(dir, "pricing.json"),
    JSON.stringify({
      currency: "USD",
      quantityBreaks: { hoodie: { tiers: [{ minQty: 2, percentOff: 5 }, { minQty: 3, percentOff: 10 }] } },
    })
  )
  return dir
}

const US_REGION = { id: "reg_1", currency_code: "usd", countries: [{ iso_2: "us" }] }

describe("bug 1: one standard-shipping rule for the cart quote and checkout", () => {
  const dir = makeDataDir()

  it("charges the standard rate just under the threshold and nothing at or above it", () => {
    const under = quoteStandardShipping(
      { itemsAfterDiscount: 74.99, currency: "usd", country: "us", itemCount: 1 },
      dir
    )
    expect(under.amount).toBe(5.95)
    expect(under.free).toBe(false)
    expect(under.threshold?.remaining).toBe(0.01)

    const at = quoteStandardShipping(
      { itemsAfterDiscount: 75, currency: "USD", country: "US", itemCount: 1 },
      dir
    )
    expect(at.amount).toBe(0)
    expect(at.free).toBe(true)
    expect(at.threshold?.qualified).toBe(true)
  })

  it("measures the threshold after discounts in the cart quote", () => {
    // $80 of items with a 10% code is $72: not free, and the estimate includes shipping.
    const totals = computeAuthoritativeCartTotals(
      {
        id: "cart_x",
        currency_code: "usd",
        region: US_REGION,
        item_subtotal: 80,
        discount_subtotal: 8,
        promotions: [{ code: "WELCOME10" }],
        items: [{ id: "l1", title: "t", quantity: 2, unit_price: 40 }],
      },
      "US",
      dir
    )
    expect(totals.discount_total).toBe(8)
    expect(totals.promo_codes).toEqual(["WELCOME10"])
    expect(totals.items_after_discount).toBe(72)
    expect(totals.free_shipping_threshold?.qualified).toBe(false)
    expect(totals.free_shipping_threshold?.remaining).toBe(3)
    expect(totals.shipping_estimate).toBe(5.95)
    expect(totals.total_estimate).toBe(77.95)
  })

  it("qualifies when the discounted subtotal still meets the threshold", () => {
    const totals = computeAuthoritativeCartTotals(
      {
        id: "cart_y",
        currency_code: "usd",
        region: US_REGION,
        item_subtotal: 121.38,
        discount_subtotal: 12.14,
        items: [{ id: "l1", title: "t", quantity: 3, unit_price: 40.46 }],
      },
      "US",
      dir
    )
    expect(totals.items_after_discount).toBe(109.24)
    expect(totals.shipping_estimate).toBe(0)
    expect(totals.total_estimate).toBe(109.24)
  })

  it("charges $6.95 against real repo data/ when subtotal is over $75 ($80.00) before WELCOME10 (-$8.00) and $72.00 after", async () => {
    const totals = computeAuthoritativeCartTotals(
      {
        id: "cart_real_over_under",
        currency_code: "usd",
        region: US_REGION,
        item_subtotal: 80,
        discount_subtotal: 8,
        promotions: [{ code: "WELCOME10" }],
        items: [{ id: "l1", title: "Blanket", quantity: 2, unit_price: 40 }],
      },
      "US"
    )
    expect(totals.subtotal).toBe(80)
    expect(totals.discount_total).toBe(8)
    expect(totals.items_after_discount).toBe(72)
    expect(totals.free_shipping_threshold?.amount).toBe(75)
    expect(totals.free_shipping_threshold?.qualified).toBe(false)
    expect(totals.free_shipping_threshold?.remaining).toBe(3)
    expect(totals.shipping_estimate).toBe(6.95)
    expect(totals.total_estimate).toBe(78.95)

    const provider = new PodStandardShippingProviderService()
    const pricedBelow = await provider.calculatePrice(
      {},
      {},
      {
        [POD_SHIPPING_CONTEXT_KEY]: {
          itemsAfterDiscount: 72,
          currency: "USD",
          country: "US",
          itemCount: 2,
        },
      } as never
    )
    expect(pricedBelow.calculated_amount).toBe(6.95)

    const pricedAbove = await provider.calculatePrice(
      {},
      {},
      {
        [POD_SHIPPING_CONTEXT_KEY]: {
          itemsAfterDiscount: 76.5,
          currency: "USD",
          country: "US",
          itemCount: 2,
        },
      } as never
    )
    expect(pricedAbove.calculated_amount).toBe(0)
  })

  it("has no threshold for another currency and no price for an empty cart", () => {
    expect(
      quoteStandardShipping({ itemsAfterDiscount: 500, currency: "EUR", country: "US", itemCount: 1 }, dir)
        .threshold
    ).toBeNull()
    expect(
      quoteStandardShipping({ itemsAfterDiscount: 0, currency: "USD", country: "US", itemCount: 0 }, dir)
        .amount
    ).toBeNull()
    const unsupported = quoteStandardShipping(
      { itemsAfterDiscount: 80, currency: "USD", country: "CA", itemCount: 1 },
      dir
    )
    expect(unsupported.amount).toBeNull()
    expect(unsupported.free).toBe(false)
  })

  it("prices the real checkout option with the same rule on both sides of the threshold", async () => {
    const provider = new PodStandardShippingProviderService()
    const ctx = (itemsAfterDiscount: number) =>
      ({
        [POD_SHIPPING_CONTEXT_KEY]: { itemsAfterDiscount, currency: "USD", country: "US", itemCount: 2 },
      }) as never
    // The provider reads the repo data dir; check it agrees with the shared function there.
    for (const basis of [10, 74.99, 75, 140]) {
      const priced = await provider.calculatePrice({}, {}, ctx(basis))
      const quote = quoteStandardShipping({
        itemsAfterDiscount: basis,
        currency: "USD",
        country: "US",
        itemCount: 2,
      })
      expect(priced.calculated_amount).toBe(quote.amount)
      expect(priced.is_calculated_price_tax_inclusive).toBe(false)
    }
    const real = quoteStandardShipping({ itemsAfterDiscount: 1, currency: "USD", country: "US", itemCount: 1 })
    const threshold = real.threshold?.amount
    expect(threshold).toBeGreaterThan(0)
    if (threshold) {
      expect((await provider.calculatePrice({}, {}, ctx(threshold))).calculated_amount).toBe(0)
      expect(
        (await provider.calculatePrice({}, {}, ctx(threshold - 0.01))).calculated_amount
      ).toBeGreaterThan(0)
    }
  })

  it("refuses to price without the cart basis instead of guessing", async () => {
    const provider = new PodStandardShippingProviderService()
    await expect(provider.calculatePrice({}, {}, {} as never)).rejects.toThrow(
      /could not be priced/
    )
    expect(readStandardShippingInput({ [POD_SHIPPING_CONTEXT_KEY]: { itemsAfterDiscount: "75" } })).toBeNull()
    expect(await provider.canCalculate()).toBe(true)
  })

  it("reads Medusa's discount totals, including BigNumber-like values", () => {
    expect(readCartDiscount({ discount_subtotal: 4.5 })).toBe(4.5)
    expect(readCartDiscount({ discount_total: 3 })).toBe(3)
    expect(readCartDiscount({})).toBe(0)
  })
})

describe("bug 2 and 3: repricing refreshes promotions, shipping and payment", () => {
  beforeEach(() => {
    calls.length = 0
    refreshRun.mockClear()
  })

  function container(items: Array<{ id: string; quantity: number; unit_price: number }>) {
    const updated: Array<{ id: string; data: Record<string, unknown> }> = []
    return {
      updated,
      resolve(key: string) {
        if (key === "query") {
          return {
            async graph(q: { entity: string }) {
              if (q.entity === "cart") {
                return {
                  data: [
                    {
                      id: "cart_1",
                      currency_code: "usd",
                      items: items.map((i) => ({
                        ...i,
                        product_id: "prod_1",
                        variant_id: "variant_1",
                        metadata: null,
                      })),
                    },
                  ],
                }
              }
              return {
                data: [
                  {
                    id: "variant_1",
                    prices: [{ amount: 44.95, currency_code: "usd" }],
                    product: { id: "prod_1", pod_template: { product_type: "hoodie" } },
                  },
                ],
              }
            },
          }
        }
        return {
          async updateLineItems(id: string, data: Record<string, unknown>) {
            calls.push("updateLineItems")
            updated.push({ id, data })
          },
        }
      },
    }
  }

  it("recomputes promotions after a quantity change moves the unit price", async () => {
    // qty 3 at the old single-unit price: the 10% tier applies and the price drops.
    const c = container([{ id: "l1", quantity: 3, unit_price: 44.95 }])
    const out = await repriceCartQuantityBreaks(c as never, "cart_1", { dataDir: makeDataDir() })
    expect(out.changed).toBe(true)
    expect(c.updated[0].data.unit_price).toBe(40.46)
    // Promotion refresh runs AFTER the unit price is written.
    expect(calls.indexOf("updateLineItems")).toBeLessThan(calls.indexOf("refreshCartItems"))
    expect(refreshRun).toHaveBeenCalledWith({ input: { cart_id: "cart_1" } })
  })

  it("removes a bulk price the remaining line no longer earns", async () => {
    // After a delete, one line of 1 remains still priced at the 2-unit tier.
    const c = container([{ id: "l2", quantity: 1, unit_price: 42.7 }])
    const out = await repriceCartQuantityBreaks(c as never, "cart_1", { dataDir: makeDataDir() })
    expect(out.changed).toBe(true)
    expect(c.updated[0].data.unit_price).toBe(44.95)
    expect(c.updated[0].data.is_custom_price).toBe(false)
    // Medusa merges metadata; "" is how the stale break is deleted.
    expect((c.updated[0].data.metadata as Record<string, unknown>)._qty_break).toBe("")
    expect(refreshRun).toHaveBeenCalledTimes(1)
  })

  it("sends an explicit delete for a removed break and keeps a current one", () => {
    expect(toMetadataUpdate({ note: "x" })).toEqual({ note: "x", _qty_break: "" })
    const kept = { _qty_break: { min_qty: 2 } }
    expect(toMetadataUpdate(kept)).toEqual(kept)
  })

  it("only refreshes an unchanged cart when asked (checkout session and completion)", async () => {
    const c = container([{ id: "l3", quantity: 1, unit_price: 44.95 }])
    expect((await repriceCartQuantityBreaks(c as never, "cart_1", { dataDir: makeDataDir() })).changed).toBe(false)
    expect(refreshRun).not.toHaveBeenCalled()
    await repriceCartQuantityBreaks(c as never, "cart_1", {
      dataDir: makeDataDir(),
      refreshEvenIfUnchanged: true,
    })
    expect(refreshRun).toHaveBeenCalledTimes(1)
  })
})

describe("bug 4: the 50-per-line cap counts the merged line", () => {
  it("blocks an add that merges into an existing line past the cap", () => {
    expect(
      findMergedQuantityOverCap(
        [{ id: "l1", variant_id: "variant_a", quantity: 40, is_custom_price: false, metadata: null }],
        [{ variant_id: "variant_a", quantity: 11 }]
      )
    ).toEqual({ variant_id: "variant_a", quantity: 51 })
    expect(
      findMergedQuantityOverCap(
        [{ id: "l1", variant_id: "variant_a", quantity: 40, is_custom_price: false, metadata: {} }],
        [{ variant_id: "variant_a", quantity: 10 }]
      )
    ).toBeNull()
  })

  it("follows Medusa's merge rule: a different personalization or a custom-priced line does not merge", () => {
    const existing = [
      { id: "l1", variant_id: "variant_a", quantity: 45, is_custom_price: false, metadata: { _data: { n: "A" } } },
      { id: "l2", variant_id: "variant_b", quantity: 45, is_custom_price: true, metadata: null },
    ]
    expect(
      findMergedQuantityOverCap(existing, [
        { variant_id: "variant_a", quantity: 10, metadata: { _data: { n: "B" } } },
        { variant_id: "variant_b", quantity: 10 },
      ])
    ).toBeNull()
    expect(
      findMergedQuantityOverCap(existing, [{ variant_id: "variant_a", quantity: 6, metadata: { _data: { n: "A" } } }])
    ).toEqual({ variant_id: "variant_a", quantity: 51 })
  })

  it("sums same-batch items that will merge into one new line", () => {
    expect(
      findMergedQuantityOverCap([], [
        { variant_id: "variant_c", quantity: 30 },
        { variant_id: "variant_c", quantity: 30 },
      ])
    ).toEqual({ variant_id: "variant_c", quantity: 60 })
  })
})

describe("completion safety net", () => {
  it("stops completion when the recomputed total differs from the one shown", () => {
    expect(totalsChangedForReview(121.4, 121.4)).toBe(false)
    expect(totalsChangedForReview(121.4, 121.404)).toBe(false)
    expect(totalsChangedForReview(128.1, 121.38)).toBe(true)
    expect(totalsChangedForReview(Number.NaN, 1)).toBe(true)
  })
})

import { sortShippingOptionsForDisplay } from "../checkout-helpers"

describe("checkout shipping option order", () => {
  it("puts the cheapest option first so Standard is the default, not Premium", () => {
    const sorted = sortShippingOptionsForDisplay([
      { id: "p", code: "premium" as const, amount: 12.95 },
      { id: "s", code: "standard" as const, amount: 5.95 },
    ])
    expect(sorted.map((o) => o.id)).toEqual(["s", "p"])
    const free = sortShippingOptionsForDisplay([
      { id: "p", code: "premium" as const, amount: 12.95 },
      { id: "s", code: "standard" as const, amount: 0 },
    ])
    expect(free[0].id).toBe("s")
  })
})
