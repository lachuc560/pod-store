import { MedusaError } from "@medusajs/framework/utils"
import { describe, expect, it, vi } from "vitest"
import {
  buildSafeCheckoutErrorResponse,
  GENERIC_CHECKOUT_ERROR,
  isShopperFixableCheckoutMessage,
} from "../checkout-errors"

describe("checkout error sanitization (T13 item 3)", () => {
  it("hides internal validation or metadata errors behind generic wording and logs reference_id", () => {
    const logger = { error: vi.fn() }
    const err = new MedusaError(
      MedusaError.Types.INVALID_DATA,
      'Unexpected metadata key "_qty_break" is not permitted on personalized lines.'
    )

    const out = buildSafeCheckoutErrorResponse(err, logger, {
      cartId: "cart_01TEST",
      stage: "validate_lines",
    })

    expect(out.isShopperFixable).toBe(false)
    expect(out.statusCode).toBe(500)
    expect(out.body.error).toBe(GENERIC_CHECKOUT_ERROR)
    expect(out.body.reference_id).toMatch(/^CHK-[0-9A-F]{8}$/)
    expect(out.body.error).not.toContain("_qty_break")
    expect(logger.error).toHaveBeenCalledTimes(1)
    expect(logger.error.mock.calls[0][0]).toContain(out.body.reference_id)
    expect(logger.error.mock.calls[0][0]).toContain("_qty_break")
  })

  it("hides unknown errors and template/database errors behind generic wording with reference_id", () => {
    const logger = { error: vi.fn() }
    const err = new Error("Postgres constraint violation on order_item_pkey")

    const out = buildSafeCheckoutErrorResponse(err, logger, { cartId: "cart_01DB" })

    expect(out.isShopperFixable).toBe(false)
    expect(out.body.error).toBe(GENERIC_CHECKOUT_ERROR)
    expect(out.body.reference_id).toMatch(/^CHK-[0-9A-F]{8}$/)
    expect(logger.error).toHaveBeenCalledTimes(1)
  })

  it("preserves plain wording for known shopper-fixable validation errors", () => {
    const logger = { error: vi.fn() }
    const messages = [
      "Personalization details are required for this product.",
      "Personalization configuration is out of date. Refresh the product page and try again.",
      "Photo for pet photo is too small (200x200px; minimum 600px required).",
      "Please enter a name.",
    ]

    for (const msg of messages) {
      expect(isShopperFixableCheckoutMessage(msg)).toBe(true)
      const out = buildSafeCheckoutErrorResponse(
        new MedusaError(MedusaError.Types.INVALID_DATA, msg),
        logger
      )
      expect(out.isShopperFixable).toBe(true)
      expect(out.statusCode).toBe(400)
      expect(out.body.error).toBe(msg)
      expect(out.body.reference_id).toBeUndefined()
    }
    expect(logger.error).not.toHaveBeenCalled()
  })
})
