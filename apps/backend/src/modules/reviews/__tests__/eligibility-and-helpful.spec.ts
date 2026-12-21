import { describe, expect, it } from "vitest"
import {
  evaluateOrderReviewEligibility,
  hashVoterSessionToken,
  normalizeOrderNumberInput,
  recordUniqueHelpfulVote,
  type OrderEligibilityCandidate,
} from "../eligibility"

function makeOrder(overrides: Partial<OrderEligibilityCandidate> = {}): OrderEligibilityCandidate {
  return {
    id: "order_01TEST",
    display_id: 1042,
    email: "buyer@example.com",
    status: "completed",
    fulfillment_status: "delivered",
    fulfillments: [
      {
        delivered_at: "2026-12-01T10:00:00Z",
        canceled_at: null,
        items: [{ line_item_id: "ordli_01", quantity: 1 }],
      },
    ],
    items: [
      {
        id: "ordli_01",
        product_id: "prod_01",
        product_handle: "wreath-ornament",
        product_title: "Family Name Wreath Ornament",
      },
    ],
    ...overrides,
  }
}

describe("review eligibility check", () => {
  it("normalizes order numbers with or without # prefix and full order IDs", () => {
    expect(normalizeOrderNumberInput("#1042").displayId).toBe(1042)
    expect(normalizeOrderNumberInput("1042").displayId).toBe(1042)
    expect(normalizeOrderNumberInput("order_01ABC123").orderId).toBe("order_01ABC123")
    expect(normalizeOrderNumberInput("bad!").displayId).toBeNull()
  })

  it("refuses missing order, wrong email, undelivered order, wrong product, and already-reviewed line", () => {
    expect(
      evaluateOrderReviewEligibility({
        order: null,
        email: "buyer@example.com",
        productHandle: "wreath-ornament",
      }).eligible
    ).toBe(false)

    expect(
      evaluateOrderReviewEligibility({
        order: makeOrder(),
        email: "other@example.com",
        productHandle: "wreath-ornament",
      }).reason
    ).toBe("email_mismatch")

    expect(
      evaluateOrderReviewEligibility({
        order: makeOrder({ fulfillment_status: "not_fulfilled", fulfillments: [] }),
        email: "buyer@example.com",
        productHandle: "wreath-ornament",
      }).reason
    ).toBe("not_delivered")

    expect(
      evaluateOrderReviewEligibility({
        order: makeOrder(),
        email: "buyer@example.com",
        productHandle: "different-mug",
      }).reason
    ).toBe("product_not_in_order")

    expect(
      evaluateOrderReviewEligibility({
        order: makeOrder(),
        email: "buyer@example.com",
        productHandle: "wreath-ornament",
        alreadyReviewedLineIds: new Set(["ordli_01"]),
      }).reason
    ).toBe("already_reviewed")
  })

  it("accepts a matching delivered order line via per-line deliveredLineIds and refuses undelivered sibling lines", () => {
    const multiLineOrder = makeOrder({
      fulfillment_status: "partially_delivered",
      fulfillments: [
        {
          delivered_at: "2026-12-01T10:00:00Z",
          canceled_at: null,
          items: [{ line_item_id: "ordli_mug", quantity: 1 }],
        },
      ],
      items: [
        {
          id: "ordli_mug",
          product_id: "prod_mug",
          product_handle: "garden-mug",
          product_title: "Garden Mug",
        },
        {
          id: "ordli_canvas",
          product_id: "prod_canvas",
          product_handle: "sunset-canvas",
          product_title: "Sunset Canvas",
        },
      ],
    })

    // Delivered mug is eligible
    const mugRes = evaluateOrderReviewEligibility({
      order: multiLineOrder,
      email: "BUYER@Example.com",
      productHandle: "garden-mug",
    })
    expect(mugRes.eligible).toBe(true)
    expect(mugRes.match?.order_line_id).toBe("ordli_mug")
    expect(mugRes.match?.customer_email).toBe("buyer@example.com")

    // Unshipped canvas on the same order MUST NOT be reviewable (Item 4)
    const canvasRes = evaluateOrderReviewEligibility({
      order: multiLineOrder,
      email: "buyer@example.com",
      productHandle: "sunset-canvas",
    })
    expect(canvasRes.eligible).toBe(false)
    expect(canvasRes.reason).toBe("not_delivered")

    // Once FulfilOrderLine marks the canvas line delivered, it becomes eligible
    const canvasDeliveredRes = evaluateOrderReviewEligibility({
      order: multiLineOrder,
      email: "buyer@example.com",
      productHandle: "sunset-canvas",
      deliveredLineIds: new Set(["ordli_canvas"]),
    })
    expect(canvasDeliveredRes.eligible).toBe(true)
    expect(canvasDeliveredRes.match?.order_line_id).toBe("ordli_canvas")
  })
})

describe("helpful vote uniqueness", () => {
  it("hashes voter tokens deterministically with HMAC secret", () => {
    const h1 = hashVoterSessionToken("tok_abc123", "secret-key")
    const h2 = hashVoterSessionToken("tok_abc123", "secret-key")
    const h3 = hashVoterSessionToken("tok_other", "secret-key")
    expect(h1).toBe(h2)
    expect(h1).not.toBe(h3)
    expect(h1).toHaveLength(64)
  })

  it("records at most one helpful vote per (review, voter_hash) and handles duplicate races", async () => {
    const store = new Set<string>()
    const repo = {
      async hasVote(reviewId: string, voterHash: string) {
        return store.has(`${reviewId}:${voterHash}`)
      },
      async createVote(reviewId: string, voterHash: string) {
        const key = `${reviewId}:${voterHash}`
        if (store.has(key)) throw new Error("duplicate key value violates unique constraint")
        store.add(key)
      },
      async countVotes(reviewId: string) {
        let c = 0
        for (const k of store) if (k.startsWith(`${reviewId}:`)) c += 1
        return c
      },
    }

    const first = await recordUniqueHelpfulVote(repo, "rev_1", "hash_a")
    expect(first).toEqual({ added: true, already_voted: false, helpful_count: 1 })

    const dup = await recordUniqueHelpfulVote(repo, "rev_1", "hash_a")
    expect(dup).toEqual({ added: false, already_voted: true, helpful_count: 1 })

    const secondVoter = await recordUniqueHelpfulVote(repo, "rev_1", "hash_b")
    expect(secondVoter).toEqual({ added: true, already_voted: false, helpful_count: 2 })
  })
})
