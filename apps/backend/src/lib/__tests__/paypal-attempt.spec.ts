import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { describe, expect, it } from "vitest"
import { checkEarlierPayPalPayment, isPayPalUnclearMessage, PAYPAL_UNCLEAR_MS } from "../paypal-attempt"

const at = Date.parse("2026-12-15T10:00:00Z")
const scope = (rows: unknown[]) =>
  ({
    resolve: (k: string) => (k === ContainerRegistrationKeys.PG_CONNECTION ? { raw: async () => ({ rows }) } : undefined),
  }) as never
const row = { data: { id: "ORDER123" }, amount: "34.95", attempted_at: new Date(at).toISOString() }
const check = (rows: unknown[], status: string | Error, total = 34.95, after = 1000) =>
  checkEarlierPayPalPayment(scope(rows), { cartId: "cart_1", total, nowMs: at + after }, async () => {
    if (status instanceof Error) throw status
    return status
  })

describe("a second PayPal payment after an unclear first one", () => {
  it("starts normally when nothing was attempted", async () => {
    expect(await check([], new Error("must not be asked"))).toBe("none")
  })
  it("uses the money PayPal already took", async () => {
    expect(await check([row], "captured")).toBe("taken")
    expect(await check([row], "pending_authorization")).toBe("taken")
  })
  it("lets a changed cart replace a taken payment, which refunds it, but not one in progress", async () => {
    expect(await check([row], "captured", 40)).toBe("none")
    expect(await check([row], "pending_authorization", 40)).toBe("unclear")
  })
  it("waits while PayPal is silent or may still take the money", async () => {
    expect(await check([row], new Error("timeout"))).toBe("unclear")
    expect(await check([row], "requires_more")).toBe("unclear")
    expect(await check([row], "requires_more", 34.95, PAYPAL_UNCLEAR_MS + 1)).toBe("none")
  })
  it("recognizes only PayPal's own unclear answers", () => {
    expect(isPayPalUnclearMessage("Could not confirm the PayPal payment. timeout")).toBe(true)
    expect(isPayPalUnclearMessage("Cart not found.")).toBe(false)
  })
})
