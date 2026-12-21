import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { afterEach, describe, expect, it } from "vitest"
import { POST as helpfulPost } from "../../../api/store/pod/reviews/[id]/helpful/route"
import { REVIEWS_MODULE } from "../index"
import {
  claimAnonymousHelpfulVoteByIp,
  hashAnonymousHelpfulVoteKey,
  HELPFUL_IP_DEDUP_TTL_MS,
  MemoryHelpfulDedupStore,
  RedisHelpfulDedupStore,
  setHelpfulDedupStoreForTesting,
} from "../helpful-dedup"

describe("helpful votes anonymous IP+review 24h Redis dedup (T13 item 6)", () => {
  const prevSecret = process.env.REVIEW_TOKEN_SECRET
  afterEach(() => {
    setHelpfulDedupStoreForTesting(null)
    if (prevSecret === undefined) delete process.env.REVIEW_TOKEN_SECRET
    else process.env.REVIEW_TOKEN_SECRET = prevSecret
  })

  it("allows only 1 anonymous vote per review per address per 24 hours across 8 cookie-less requests", async () => {
    process.env.REVIEW_TOKEN_SECRET = "test-review-secret-32-chars-minimum-xyz"
    const store = new MemoryHelpfulDedupStore()
    setHelpfulDedupStoreForTesting(store)

    const voteRows: Array<{ review_id: string; voter_hash: string }> = []
    const reviewsService = {
      async listReviews() {
        return [{ id: "rev_01TEST", status: "approved" }]
      },
      async listReviewHelpfulVotes(filter: { review_id: string; voter_hash: string }) {
        return voteRows.filter(
          (v) => v.review_id === filter.review_id && v.voter_hash === filter.voter_hash
        )
      },
      async createReviewHelpfulVotes(data: { review_id: string; voter_hash: string }) {
        voteRows.push({ review_id: data.review_id, voter_hash: data.voter_hash })
      },
      async countHelpfulVotesByReviewIds(ids: string[]) {
        const m = new Map<string, number>()
        for (const id of ids) {
          m.set(id, voteRows.filter((v) => v.review_id === id).length)
        }
        return m
      },
    }

    const sendVote = async (ip: string, cookieHeader?: string) => {
      let statusCode = 0
      let payload: Record<string, unknown> = {}
      const req = {
        params: { id: "rev_01TEST" },
        headers: cookieHeader ? { cookie: cookieHeader } : {},
        socket: { remoteAddress: ip },
        scope: {
          resolve(key: string) {
            if (key === REVIEWS_MODULE) return reviewsService
            throw new Error(`Unknown key: ${key}`)
          },
        },
      } as unknown as AuthenticatedMedusaRequest
      const res = {
        setHeader() {},
        status(code: number) {
          statusCode = code
          return this
        },
        json(body: Record<string, unknown>) {
          payload = body
          return this
        },
      } as unknown as MedusaResponse
      await helpfulPost(req, res)
      return { statusCode, payload }
    }

    // 8 anonymous requests without a cookie from the same IP -> only 1 vote row inserted!
    const first = await sendVote("203.0.113.10")
    expect(first.statusCode).toBe(200)
    expect(first.payload.added).toBe(true)
    expect(first.payload.already_voted).toBe(false)
    expect(first.payload.helpful_count).toBe(1)

    for (let i = 0; i < 7; i += 1) {
      const repeat = await sendVote("203.0.113.10")
      expect(repeat.statusCode).toBe(200)
      expect(repeat.payload.added).toBe(false)
      expect(repeat.payload.already_voted).toBe(true)
      expect(repeat.payload.helpful_count).toBe(1)
    }
    expect(voteRows).toHaveLength(1)

    // Different IP can still vote once
    const otherIp = await sendVote("203.0.113.11")
    expect(otherIp.statusCode).toBe(200)
    expect(otherIp.payload.added).toBe(true)
    expect(otherIp.payload.helpful_count).toBe(2)
    expect(voteRows).toHaveLength(2)
  })

  it("uses Redis SET NX PX with 24 hour TTL and hashed address+review key", async () => {
    const seenCalls: Array<{ key: string; value: string; ttlMs: number }> = []
    const keys = new Set<string>()
    const fakeRedis = {
      async setIfAbsentWithExpiry(key: string, value: string, ttlMs: number) {
        seenCalls.push({ key, value, ttlMs })
        if (keys.has(key)) return false
        keys.add(key)
        return true
      },
    }
    const store = new RedisHelpfulDedupStore({ redisClient: fakeRedis, failClosed: true })

    const first = await claimAnonymousHelpfulVoteByIp("rev_abc", "198.51.100.4", { store })
    const second = await claimAnonymousHelpfulVoteByIp("rev_abc", "198.51.100.4", { store })
    expect(first).toBe(true)
    expect(second).toBe(false)
    expect(seenCalls).toHaveLength(2)
    expect(seenCalls[0].ttlMs).toBe(HELPFUL_IP_DEDUP_TTL_MS)
    expect(seenCalls[0].key).not.toContain("198.51.100.4")
    expect(seenCalls[0].key).toContain(hashAnonymousHelpfulVoteKey("198.51.100.4", "rev_abc"))
  })
})
