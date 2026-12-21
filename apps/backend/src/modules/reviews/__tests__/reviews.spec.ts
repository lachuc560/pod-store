import { describe, expect, it } from "vitest"
import { validateAndNormalizeReviewSubmission } from "../service"
import { signReviewToken, verifyReviewToken } from "../signed-link"
import {
  computeMentionedTopics,
  computeReviewSummary,
  loadReviewTopicsConfig,
  reviewMatchesTopic,
} from "../topics"

describe("reviews signed links", () => {
  const env = { REVIEW_TOKEN_SECRET: "test_review_signing_secret_value_123" }

  it("signs and verifies a valid review token", () => {
    const now = Date.UTC(2026, 11, 1, 12, 0, 0)
    const signed = signReviewToken(
      {
        invite_id: "revinv_1",
        order_id: "ord_1",
        order_line_id: "line_1",
        product_id: "prod_1",
        product_handle: "wreath-ornament",
        ttlSeconds: 3600,
        nowMs: now,
      },
      env
    )

    const verified = verifyReviewToken(signed.token, { nowMs: now + 1000, env })
    expect(verified.ok).toBe(true)
    if (verified.ok) {
      expect(verified.payload.invite_id).toBe("revinv_1")
      expect(verified.payload.order_line_id).toBe("line_1")
      expect(verified.tokenHash).toBe(signed.tokenHash)
    }
  })

  it("rejects tampered and expired tokens", () => {
    const now = Date.UTC(2026, 11, 1, 12, 0, 0)
    const signed = signReviewToken(
      {
        invite_id: "revinv_2",
        order_id: "ord_2",
        order_line_id: "line_2",
        product_id: "prod_2",
        product_handle: "wildflower-mug",
        ttlSeconds: 60,
        nowMs: now,
      },
      env
    )

    const tampered = verifyReviewToken(`${signed.token}x`, { nowMs: now + 1000, env })
    expect(tampered.ok).toBe(false)
    if (!tampered.ok) expect(tampered.reason).toBe("invalid_signature")

    const expired = verifyReviewToken(signed.token, { nowMs: now + 120_000, env })
    expect(expired.ok).toBe(false)
    if (!expired.ok) expect(expired.reason).toBe("expired")
  })
})

describe("reviews topics, summary, and validation", () => {
  it("computes mentioned topics from data/review-topics.json and filters matches", () => {
    const config = loadReviewTopicsConfig(true)
    expect(config.topics.length).toBeGreaterThanOrEqual(5)

    const fixtureReviews = [
      {
        rating: 5,
        title: "Crisp printing and fast shipping",
        body: "The name spelling matched the preview and arrived early in a sturdy box.",
      },
      {
        rating: 4,
        title: "Great gift for mom",
        body: "Vivid colors on the ceramic finish and packed safely.",
      },
    ]

    const topics = computeMentionedTopics(fixtureReviews, config)
    const printTopic = topics.find((t) => t.slug === "print-quality")
    const packagingTopic = topics.find((t) => t.slug === "packaging")
    expect(printTopic?.count).toBe(2)
    expect(packagingTopic?.count).toBe(2)

    expect(reviewMatchesTopic(fixtureReviews[0], "shipping-speed", config)).toBe(true)
    expect(reviewMatchesTopic(fixtureReviews[1], "shipping-speed", config)).toBe(false)

    const summary = computeReviewSummary(fixtureReviews)
    expect(summary.count).toBe(2)
    expect(summary.average).toBe(4.5)
    expect(summary.breakdown[5]).toBe(1)
    expect(summary.breakdown[4]).toBe(1)
  })

  it("returns empty summary when there are no reviews", () => {
    const summary = computeReviewSummary([])
    expect(summary.count).toBe(0)
    expect(summary.average).toBeNull()
  })

  it("validates and normalises review submissions with opaque upload IDs only and rejects URLs", () => {
    const ok = validateAndNormalizeReviewSubmission({
      author_name: "  Alex   M. ",
      rating: 5,
      title: "  Loved   the ornament ",
      body: "Print quality was crisp and matched our live preview.",
      photo_ids: ["podupl_01ABC12345"],
    })
    expect(ok.ok).toBe(true)
    if (ok.ok) {
      expect(ok.data.author_name).toBe("Alex M.")
      expect(ok.data.title).toBe("Loved the ornament")
      expect(ok.data.photo_ids).toEqual(["podupl_01ABC12345"])
    }

    const urlPhoto = validateAndNormalizeReviewSubmission({
      author_name: "Alex",
      rating: 5,
      title: "Great mug",
      body: "Solid mug with crisp printing.",
      photos: ["/api/uploads/up_abc12345"],
    })
    expect(urlPhoto.ok).toBe(false)

    const remotePhoto = validateAndNormalizeReviewSubmission({
      author_name: "Alex",
      rating: 5,
      title: "Great mug",
      body: "Solid mug with crisp printing.",
      photos: ["https://evil.example/x.jpg"],
    })
    expect(remotePhoto.ok).toBe(false)
  })
})
