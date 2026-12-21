import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { NOT_DELIVERED_MESSAGE, POST } from "../route"

const lookupMock = vi.fn()
const enqueueMock = vi.fn()

vi.mock("../../../../../../modules/reviews/invite-outbox", () => ({
  lookupOrderAndEvaluateEligibility: (...a: unknown[]) => lookupMock(...a),
  enqueueReviewInviteRequest: (...a: unknown[]) => enqueueMock(...a),
  getOrCreateStableReviewInvite: vi.fn(),
}))
vi.mock("../../../../../../lib/upload-attachments", () => ({ resolvePgConnectionOptional: () => null }))


function call(body: Record<string, unknown>) {
  const state: { status: number; body: Record<string, unknown> } = { status: 0, body: {} }
  const res = {
    setHeader() {
      return res
    },
    status(c: number) {
      state.status = c
      return res
    },
    json(b: Record<string, unknown>) {
      state.body = b
      return res
    },
  } as unknown as MedusaResponse
  const req = { scope: {}, body } as unknown as AuthenticatedMedusaRequest
  return POST(req, res).then(() => state)
}

beforeEach(() => {
  lookupMock.mockReset()
  enqueueMock.mockReset()
  enqueueMock.mockResolvedValue(undefined)
})

describe("review request for an order that is not delivered yet (item 9)", () => {
  it("tells the matching shopper reviews open after delivery, and queues nothing", async () => {
    lookupMock.mockResolvedValue({
      order: { id: "order_1", status: "pending" },
      verdict: { eligible: false, reason: "not_delivered", message: "x" },
      isAuthenticatedOwner: false,
    })
    const out = await call({ order_number: "1001", email: "buyer@example.com", product_handle: "mug" })
    expect(out.status).toBe(200)
    expect(out.body.reason).toBe("not_delivered")
    expect(out.body.emailed).toBe(false)
    expect(out.body.message).toBe(NOT_DELIVERED_MESSAGE)
    expect(enqueueMock).not.toHaveBeenCalled()
  })

  it("keeps the uniform answer for unknown orders and email mismatches", async () => {
    for (const reason of ["order_not_found", "email_mismatch", "product_not_in_order"]) {
      lookupMock.mockResolvedValue({
        order: reason === "order_not_found" ? null : { id: "order_1", status: "pending" },
        verdict: { eligible: false, reason, message: "x" },
        isAuthenticatedOwner: false,
      })
      const out = await call({ order_number: "1001", email: "someone@example.com" })
      expect(out.body.emailed).toBe(true)
      expect(out.body.message).toBe("If that order exists we have emailed a review link.")
    }
    expect(enqueueMock).toHaveBeenCalledTimes(3)
  })

  it("keeps the uniform answer for a canceled order", async () => {
    lookupMock.mockResolvedValue({
      order: { id: "order_1", status: "canceled" },
      verdict: { eligible: false, reason: "not_delivered", message: "x" },
      isAuthenticatedOwner: false,
    })
    const out = await call({ order_number: "1001", email: "buyer@example.com" })
    expect(out.body.emailed).toBe(true)
    expect(enqueueMock).toHaveBeenCalledTimes(1)
  })
})
