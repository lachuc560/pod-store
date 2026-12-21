import { EventEmitter } from "node:events"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { describe, expect, it } from "vitest"
import { POST as adminReviewsPost } from "../../api/admin/reviews/route"
import {
  enforceAdminAccessPolicy,
  enforceStreamingBodyLimit,
} from "../../api/middlewares"
import {
  MemoryRateLimitStore,
  RateLimitBackendUnavailableError,
  RedisRateLimitStore,
} from "../../api/rate-limit"
import { listOrdersForCustomerId } from "../../api/store/pod/account/orders/route"
import { GET as productReviewsGet } from "../../api/store/pod/products/[handle]/reviews/route"
import {
  isMedusaPromotionActive,
  isPromoBannerAllowedForEnv,
} from "../../api/store/pod/promo/active/route"
import { POST as helpfulPost } from "../../api/store/pod/reviews/[id]/helpful/route"
import {
  getOrCreateStableReviewInvite,
  POST as checkEligibilityPost,
} from "../../api/store/pod/reviews/check-eligibility/route"
import { processPendingReviewInviteRequests } from "../../modules/reviews/invite-outbox"
import { POST as reviewSubmitPost } from "../../api/store/pod/reviews/submit/route"
import { POST as supportTicketPost } from "../../api/store/pod/support/tickets/route"
import {
  PhotoUploadError,
  validateAndReencodePhoto,
} from "../../api/store/pod/uploads/route"
import { POD_MODULE } from "../../modules/pod"
import { REVIEWS_MODULE } from "../../modules/reviews"
import {
  issueSignedVoterCookie,
  verifySignedVoterCookie,
} from "../../modules/reviews/eligibility"
import ReviewsModuleService, {
  aggregateRowToBreakdown,
  ReviewSubmissionError,
} from "../../modules/reviews/service"
import { signReviewToken } from "../../modules/reviews/signed-link"
import { SUPPORT_MODULE } from "../../modules/support"
import {
  computeSupportTicketPayloadFingerprint,
  SupportTicketError,
} from "../../modules/support/service"
import {
  buildPasswordResetEmailHtml,
  extractResetTokenTtlSeconds,
  formatResetExpiryPhrase,
} from "../../subscribers/customer-password-reset"
import { clientIp, signBffAuthHeader, trustedForwardedHost } from "../client-ip"
import { DEMO_DATA_TABLES } from "../demo-data"
import { createLimiterIoredisClient, IoredisLimiterAdapter } from "../redis-store"
import {
  assertProductionNoDemoRows,
  assertProductionStartupConfig,
  ProductionConfigError,
} from "../startup-config"
import {
  detectImageMagicBytes,
  resetUploadRateLimitForTests,
  withAddressUploadSlot,
} from "../upload-security"

function createMockRes() {
  const headers: Record<string, string | string[]> = {}
  let statusCode = 200
  let jsonBody: unknown = null
  const emitter = new EventEmitter()
  const res = Object.assign(emitter, {
    headersSent: false,
    setHeader(name: string, val: string | string[]) {
      headers[name.toLowerCase()] = val
    },
    status(code: number) {
      statusCode = code
      return res
    },
    json(body: unknown) {
      jsonBody = body
      res.headersSent = true
      return res
    },
    getState() {
      return { statusCode, body: jsonBody, headers }
    },
  })
  return res
}

function makeFakePngWithDimensions(width: number, height: number): Buffer {
  // Valid PNG signature + IHDR chunk with requested width & height (never allocates full pixel buffer)
  const buf = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.writeUInt32BE(13, 8) // IHDR length
  buf.write("IHDR", 12, "ascii")
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  buf[24] = 8 // bit depth
  buf[25] = 2 // color type RGB
  buf[26] = 0 // compression
  buf[27] = 0 // filter
  buf[28] = 0 // interlace
  return buf
}

describe("T12 security & correctness fixes (backend)", () => {
  it("Item 1: account orders authorizes by customer_id only (guest order email does not leak to customer B)", async () => {
    const dbOrders = [
      {
        id: "ord_guest_1",
        customer_id: null,
        email: "shared@example.com",
        display_id: 1001,
        currency_code: "usd",
        total: 25,
        created_at: "2026-12-01T10:00:00Z",
        items: [],
      },
      {
        id: "ord_cust_a_1",
        customer_id: "cus_A",
        email: "a@example.com",
        display_id: 1002,
        currency_code: "usd",
        total: 35,
        created_at: "2026-12-02T10:00:00Z",
        items: [],
      },
    ]

    const listCalls: Array<Record<string, unknown>> = []
    const scope = {
      resolve(key: string) {
        if (key === Modules.ORDER) {
          return {
            async listAndCountOrders(filters: Record<string, unknown>) {
              listCalls.push(filters)
              const matched = dbOrders.filter((o) => o.customer_id === filters.customer_id)
              return [matched, matched.length]
            },
          }
        }
        if (key === ContainerRegistrationKeys.QUERY) {
          return {
            async graph(args: { entity: string; filters?: { id?: string[] } }) {
              if (args.entity === "order") {
                const ids = args.filters?.id ?? []
                return { data: dbOrders.filter((o) => ids.includes(o.id)) }
              }
              return { data: [] }
            },
          }
        }
        return {
          async listFulfilOrderStates() {
            return []
          },
          async listFulfilRequests() {
            return []
          },
        }
      },
    }

    // Customer B registered with the same email as the guest order -> sees ZERO orders
    const resB = await listOrdersForCustomerId(scope, "cus_B")
    expect(resB.orders).toHaveLength(0)
    expect(listCalls[0]).toEqual({ customer_id: "cus_B" })

    // Customer A sees ONLY their own order
    const resA = await listOrdersForCustomerId(scope, "cus_A")
    expect(resA.orders).toHaveLength(1)
    expect(resA.orders[0].id).toBe("ord_cust_a_1")
  })

  it("Item 3: check-eligibility never returns token to unauthenticated caller, emails link, and re-check keeps existing token valid", async () => {
    process.env.REVIEW_TOKEN_SECRET = "test_review_secret_value_1234567890"
    const invites: Array<Record<string, unknown>> = []
    const sentEmails: Array<Record<string, unknown>> = []

    const mockReviewsService = {
      async listReviews() {
        return []
      },
      async listReviewInvites(filter: { order_line_id?: string }) {
        return invites.filter((i) => i.order_line_id === filter.order_line_id)
      },
      async createReviewInvites(data: Record<string, unknown>) {
        invites.push({ ...data })
        return data
      },
      async updateReviewInvites(data: Record<string, unknown>) {
        const idx = invites.findIndex((i) => i.id === data.id)
        if (idx >= 0) invites[idx] = { ...invites[idx], ...data }
        return invites[idx]
      },
    }

    const orderRow = {
      id: "order_01OWNER",
      customer_id: "cus_owner",
      display_id: 2042,
      email: "owner@example.com",
      status: "completed",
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
      ],
    }

    const outboxRows: Array<Record<string, unknown>> = []
    const mockFulfilService = {
      async listFulfilOrderLines() {
        return []
      },
      async listFulfilRequests() {
        return []
      },
      async createFulfilEmailOutboxes(row: Record<string, unknown>) {
        const created = { id: `fmail_${outboxRows.length + 1}`, ...row }
        outboxRows.push(created)
        return created
      },
      async listAllEmailOutbox(filter?: { status?: string }) {
        return outboxRows.filter((r) => !filter?.status || r.status === filter.status)
      },
      async claimEmailOutboxRow(id: string) {
        const row = outboxRows.find((r) => r.id === id && r.status === "pending")
        if (!row) return false
        row.status = "sending"
        return true
      },
      async updateFulfilEmailOutboxes(patch: Record<string, unknown>) {
        const row = outboxRows.find((r) => r.id === patch.id)
        if (row) Object.assign(row, patch)
        return row
      },
    }

    const makeScope = () => ({
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.QUERY) {
          return {
            async graph(args: { filters?: { display_id?: number } }) {
              return {
                data: args.filters?.display_id === 2042 ? [orderRow] : [],
              }
            },
          }
        }
        if (key === REVIEWS_MODULE) return mockReviewsService
        if (key === Modules.NOTIFICATION) {
          return {
            async createNotifications(n: Record<string, unknown>) {
              sentEmails.push(n)
              return n
            },
          }
        }
        return mockFulfilService
      },
    })

    const makeReq = (authCustomerId: string | null, body: Record<string, unknown>) =>
      ({
        body,
        auth_context: authCustomerId
          ? { actor_type: "customer", actor_id: authCustomerId }
          : undefined,
        scope: makeScope(),
      }) as never

    // 1. Unauthenticated caller with REAL order -> NO token in response, neutral outbox row written before answer, worker sends email!
    const resUnauthReal = createMockRes()
    await checkEligibilityPost(
      makeReq(null, { order_number: "#2042", email: "owner@example.com", product_handle: "garden-mug" }),
      resUnauthReal as never
    )
    const bodyReal = resUnauthReal.getState().body as Record<string, unknown>
    expect(bodyReal.token).toBeUndefined()
    expect(bodyReal.emailed).toBe(true)
    expect(bodyReal.message).toBe("If that order exists we have emailed a review link.")
    await processPendingReviewInviteRequests(makeScope() as never)
    expect(sentEmails).toHaveLength(1)
    expect(sentEmails[0].to).toBe("owner@example.com")

    // 2. Unauthenticated caller with NON-EXISTENT order -> exact same response body!
    const resUnauthFake = createMockRes()
    await checkEligibilityPost(
      makeReq(null, { order_number: "#9999", email: "nobody@example.com", product_handle: "garden-mug" }),
      resUnauthFake as never
    )
    await processPendingReviewInviteRequests(makeScope() as never)
    expect(resUnauthFake.getState().body).toEqual(bodyReal)

    // 3. Authenticated owner gets token directly, AND token_hash was NOT rotated/invalidated!
    const hashBefore = invites[0].token_hash
    const resAuth = createMockRes()
    await checkEligibilityPost(
      makeReq("cus_owner", { order_number: "#2042", product_handle: "garden-mug" }),
      resAuth as never
    )
    const bodyAuth = resAuth.getState().body as Record<string, unknown>
    expect(bodyAuth.eligible).toBe(true)
    expect(typeof bodyAuth.token).toBe("string")
    expect(invites[0].token_hash).toBe(hashBefore)

    // 4. Re-checking via getOrCreateStableReviewInvite returns the exact same token without invalidation
    const second = await getOrCreateStableReviewInvite(mockReviewsService as never, {
      order_id: "order_01OWNER",
      order_line_id: "ordli_mug",
      product_id: "prod_mug",
      product_handle: "garden-mug",
      product_title: "Garden Mug",
      customer_email: "owner@example.com",
    })
    expect(second.reused).toBe(true)
    expect(second.token).toBe(bodyAuth.token)
  })

  it("Item 5: parallel review submissions allow exactly one 201 and return 409 for the duplicate", async () => {
    process.env.REVIEW_TOKEN_SECRET = "test_review_secret_value_1234567890"
    let inviteUsedAt: Date | null = null
    const createdReviews: Array<Record<string, unknown>> = []

    const signed = signReviewToken({
      invite_id: "revinv_parallel_1",
      order_id: "ord_1",
      order_line_id: "ordli_parallel_1",
      product_id: "prod_1",
      product_handle: "garden-mug",
    })

    const fakeService = {
      async listReviewInvites() {
        return [
          {
            id: "revinv_parallel_1",
            order_id: "ord_1",
            order_line_id: "ordli_parallel_1",
            product_id: "prod_1",
            product_handle: "garden-mug",
            customer_email: "buyer@example.com",
            token_hash: signed.tokenHash,
            expires_at: signed.expiresAt,
            used_at: inviteUsedAt,
          },
        ]
      },
      async submitVerifiedReviewAtomic(input: Record<string, unknown>) {
        // Simulate atomic DB compare-and-set / unique constraint on order_line_id
        if (inviteUsedAt || createdReviews.some((r) => r.order_line_id === input.order_line_id)) {
          throw new ReviewSubmissionError(
            409,
            "A review has already been submitted for this order item."
          )
        }
        inviteUsedAt = new Date()
        const row = { id: "rev_1", status: "pending", product_handle: input.product_handle, ...input }
        createdReviews.push(row)
        return row
      },
    }

    const runSubmit = async () => {
      const res = createMockRes()
      await reviewSubmitPost(
        {
          body: {
            token: signed.token,
            rating: 5,
            author_name: "Jamie",
            title: "Great mug",
            body: "Crisp print and arrived safely packed.",
          },
          scope: {
            resolve(key: string) {
              if (key === REVIEWS_MODULE) return fakeService
              return {}
            },
          },
        } as never,
        res as never
      )
      return res.getState().statusCode
    }

    const statuses = await Promise.all([runSubmit(), runSubmit()])
    expect(statuses.sort()).toEqual([201, 409])
    expect(createdReviews).toHaveLength(1)
  })

  it("Item 6: cross-purpose upload attachment attempts are refused with 403/400", async () => {
    process.env.REVIEW_TOKEN_SECRET = "test_review_secret_value_1234567890"
    const signed = signReviewToken({
      invite_id: "revinv_scope_1",
      order_id: "ord_1",
      order_line_id: "ordli_scope_1",
      product_id: "prod_1",
      product_handle: "garden-mug",
    })

    const uploadsById: Record<string, Record<string, unknown>> = {
      podupl_personal_1: {
        id: "podupl_personal_1",
        purpose: "personalisation",
        owner_key: "sess_abc",
        attached_entity_id: null,
      },
      podupl_support_1: {
        id: "podupl_support_1",
        purpose: "support",
        owner_key: "subkey_0123456789abcdef",
        attached_entity_id: null,
      },
      podupl_review_other: {
        id: "podupl_review_other",
        purpose: "review",
        owner_key: "revinv_DIFFERENT",
        attached_entity_id: null,
      },
    }

    const scope = {
      resolve(key: string) {
        if (key === REVIEWS_MODULE) {
          return {
            async listReviewInvites() {
              return [
                {
                  id: "revinv_scope_1",
                  order_id: "ord_1",
                  order_line_id: "ordli_scope_1",
                  product_id: "prod_1",
                  product_handle: "garden-mug",
                  customer_email: "buyer@example.com",
                  token_hash: signed.tokenHash,
                  expires_at: signed.expiresAt,
                  used_at: null,
                },
              ]
            },
          }
        }
        if (key === POD_MODULE) {
          return {
            async listPodUploads(filter: { id: string }) {
              const row = uploadsById[filter.id]
              return row ? [row] : []
            },
          }
        }
        if (key === SUPPORT_MODULE) {
          return {
            async listSupportTickets() {
              return []
            },
            async createSupportTicketAtomic(input: { data: { photo_upload_id: string | null; submission_key: string | null } }) {
              if (input.data.photo_upload_id) {
                const upl = uploadsById[input.data.photo_upload_id]
                if (!upl) throw new SupportTicketError(400, "Attached photo upload was not found.")
                if (upl.purpose !== "support") {
                  throw new SupportTicketError(403, "This upload cannot be attached to a support ticket.")
                }
                if (upl.owner_key !== input.data.submission_key) {
                  throw new SupportTicketError(403, "This upload does not belong to your support submission.")
                }
              }
              return { ticket: { id: "tkt_test", ticket_number: "SUP-TEST", topic: "other", status: "new", email_sent: false, created_at: new Date() }, replayed: false }
            },
          }
        }
        return {}
      },
    }

    // 1. Personalisation upload cannot be attached to a review -> 403
    const res1 = createMockRes()
    await reviewSubmitPost(
      {
        body: {
          token: signed.token,
          rating: 5,
          author_name: "Jamie",
          title: "Great mug",
          body: "Crisp print and arrived safely packed.",
          photo_ids: ["podupl_personal_1"],
        },
        scope,
      } as never,
      res1 as never
    )
    expect(res1.getState().statusCode).toBe(403)

    // 2. Support upload cannot be attached to a review -> 403
    const res2 = createMockRes()
    await reviewSubmitPost(
      {
        body: {
          token: signed.token,
          rating: 5,
          author_name: "Jamie",
          title: "Great mug",
          body: "Crisp print and arrived safely packed.",
          photo_ids: ["podupl_support_1"],
        },
        scope,
      } as never,
      res2 as never
    )
    expect(res2.getState().statusCode).toBe(403)

    // 3. Another invite's review upload cannot be attached -> 403
    const res3 = createMockRes()
    await reviewSubmitPost(
      {
        body: {
          token: signed.token,
          rating: 5,
          author_name: "Jamie",
          title: "Great mug",
          body: "Crisp print and arrived safely packed.",
          photo_ids: ["podupl_review_other"],
        },
        scope,
      } as never,
      res3 as never
    )
    expect(res3.getState().statusCode).toBe(403)

    // 4. Personalisation upload cannot be attached to a support ticket -> 403
    const res4 = createMockRes()
    await supportTicketPost(
      {
        headers: {},
        body: {
          topic: "damaged-item",
          email: "buyer@example.com",
          message: "My mug handle broke during transit.",
          photo_upload_id: "podupl_personal_1",
          submission_key: "subkey_0123456789abcdef",
        },
        scope,
      } as never,
      res4 as never
    )
    expect(res4.getState().statusCode).toBe(403)
  })

  it("Item 7: clientIp & trustedForwardedHost only trust headers from TRUSTED_PROXY_CIDRS; Redis rate limiter works & fails closed in prod", async () => {
    // Untrusted direct peer spoofing X-Forwarded-For and X-Forwarded-Host -> IGNORED
    const spoofedReq = {
      socket: { remoteAddress: "198.51.100.77" },
      headers: {
        "x-forwarded-for": "127.0.0.1",
        "x-forwarded-host": "admin.example.com",
        host: "public.example.com",
      },
    }
    expect(clientIp(spoofedReq)).toBe("198.51.100.77")
    expect(trustedForwardedHost(spoofedReq)).toBe("public.example.com")

    // Trusted proxy peer (127.0.0.1) WITHOUT X-BFF-Auth -> ignores X-Forwarded-For and returns peer
    const unsignedProxiedReq = {
      socket: { remoteAddress: "::ffff:127.0.0.1" },
      headers: {
        "x-forwarded-for": "1.2.3.4, 203.0.113.55",
        "x-forwarded-host": "admin.example.com",
        host: "backend:59000",
      },
    }
    expect(clientIp(unsignedProxiedReq)).toBe("127.0.0.1")
    expect(trustedForwardedHost(unsignedProxiedReq)).toBe("admin.example.com")

    // Trusted proxy peer (127.0.0.1) WITH valid X-BFF-Auth -> accepts signed shopper IP
    const bffSecret = "test_bff_secret_for_unit_test_0123456789abcdef"
    const proxiedReq = {
      socket: { remoteAddress: "::ffff:127.0.0.1" },
      headers: {
        "x-forwarded-for": "1.2.3.4, 203.0.113.55",
        "x-bff-auth": signBffAuthHeader("203.0.113.55", bffSecret) || "",
        "x-forwarded-host": "admin.example.com",
        host: "backend:59000",
      },
    }
    expect(clientIp(proxiedReq, { BFF_AUTH_SECRET: bffSecret })).toBe("203.0.113.55")

    // Admin access policy fails closed in production when spoofed from untrusted peer
    const prevEnv = { ...process.env }
    try {
      process.env.NODE_ENV = "production"
      process.env.ADMIN_DOMAIN = "admin.example.com"
      process.env.ADMIN_ALLOW_IPS = "203.0.113.55/32"

      const resDenied = createMockRes()
      let passed = false
      enforceAdminAccessPolicy(spoofedReq as never, resDenied as never, () => {
        passed = true
      })
      expect(passed).toBe(false)
      expect(resDenied.getState().statusCode).toBe(403)

      const resAllowed = createMockRes()
      enforceAdminAccessPolicy(proxiedReq as never, resAllowed as never, () => {
        passed = true
      })
      expect(passed).toBe(true)
    } finally {
      process.env = prevEnv
    }

    // Redis rate limit store: fail-closed in production when Redis throws, fallback in dev
    const brokenRedis = {
      async atomicIncrWithExpiry(): Promise<{ count: number; pttlMs: number }> {
        throw new Error("ECONNREFUSED")
      },
    }
    const prodStore = new RedisRateLimitStore({
      redisClient: brokenRedis,
      failClosed: true,
    })
    await expect(prodStore.hit("k1", 60_000)).rejects.toBeInstanceOf(
      RateLimitBackendUnavailableError
    )

    const devStore = new RedisRateLimitStore({
      redisClient: brokenRedis,
      fallback: new MemoryRateLimitStore(),
      failClosed: false,
    })
    const hit1 = await devStore.hit("k1", 60_000)
    expect(hit1.count).toBe(1)

    // Real local Redis check (port 56379) when available (using ioredis adapter)
    const rawIoredis = createLimiterIoredisClient(
      process.env.REDIS_URL || "redis://127.0.0.1:56379",
      { commandTimeoutMs: 1000 }
    )
    const realRedis = new IoredisLimiterAdapter(rawIoredis, true)
    try {
      await new Promise<void>((resolve, reject) => {
        if (rawIoredis.status === "ready") return resolve()
        rawIoredis.once("ready", () => resolve())
        rawIoredis.once("error", reject)
      })
      const testKey = `pod:rl:test:${Date.now()}`
      const r1 = await realRedis.atomicIncrWithExpiry(testKey, 5000)
      const r2 = await realRedis.atomicIncrWithExpiry(testKey, 5000)
      expect(r1.count).toBe(1)
      expect(r2.count).toBe(2)
      expect(r2.pttlMs).toBeGreaterThan(0)
    } finally {
      await realRedis.close()
    }
  })

  it("Item 10: password reset email derives expiry phrase directly from JWT exp - iat", () => {
    const header = Buffer.from(JSON.stringify({ alg: "HS256" })).toString("base64url")
    const payload = Buffer.from(
      JSON.stringify({ iat: 1_700_000_000, exp: 1_700_000_000 + 20 * 60 })
    ).toString("base64url")
    const fakeToken = `${header}.${payload}.sig`

    const ttl = extractResetTokenTtlSeconds(fakeToken)
    expect(ttl).toBe(1200)
    expect(formatResetExpiryPhrase(ttl)).toBe("20 minutes")

    const html = buildPasswordResetEmailHtml({
      storeName: "POD Store",
      resetUrl: "http://localhost:58000/account/reset-password?token=x",
      email: "user@example.com",
      ttlSeconds: ttl,
    })
    expect(html).toContain("This link expires in 20 minutes.")
  })

  it("Item 12: enforceStreamingBodyLimit cuts off chunked body without Content-Length with 413", () => {
    const req = Object.assign(new EventEmitter(), {
      headers: {}, // No Content-Length!
      readable: true,
      readableEnded: false,
      complete: false,
      paused: false,
      destroyed: false,
      pause() {
        this.paused = true
      },
      destroy() {
        this.destroyed = true
      },
    })
    const res = createMockRes()
    let nextCalled = false
    enforceStreamingBodyLimit(req as never, res as never, () => {
      nextCalled = true
    }, 1024, "1 KB")

    expect(nextCalled).toBe(true)
    req.emit("data", Buffer.alloc(600))
    expect(res.headersSent).toBe(false)
    req.emit("data", Buffer.alloc(600)) // total 1200 > 1024
    expect(res.headersSent).toBe(true)
    expect(res.getState().statusCode).toBe(413)
    expect(req.destroyed).toBe(true)
  })

  it("Item 13: upload pipeline rejects renamed non-images (magic bytes), >20 MB buffers, 20000x20000 images, and enforces per-IP concurrency", async () => {
    // 1. Renamed non-image (.jpg declared as image/jpeg but HTML/text bytes)
    const fakeJpg = Buffer.from("<html><body>not a jpeg</body></html>", "utf8")
    expect(detectImageMagicBytes(fakeJpg)).toBeNull()
    await expect(validateAndReencodePhoto(fakeJpg, "image/jpeg")).rejects.toThrow(PhotoUploadError)

    // 2. Oversized buffer (>20 MB)
    const oversized = Buffer.alloc(20 * 1024 * 1024 + 64)
    oversized[0] = 0xff
    oversized[1] = 0xd8
    oversized[2] = 0xff
    await expect(validateAndReencodePhoto(oversized, "image/jpeg")).rejects.toMatchObject({
      status: 413,
    })

    // 3. 20000 x 20000 pixel image bomb (400 MP > 60 MP limit)
    const hugePng = makeFakePngWithDimensions(20000, 20000)
    expect(detectImageMagicBytes(hugePng)).toBe("png")
    await expect(validateAndReencodePhoto(hugePng, "image/png")).rejects.toMatchObject({
      status: 400,
    })

    // 4. Per-address upload concurrency cap (max 2 in flight per IP)
    resetUploadRateLimitForTests()
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    const p1 = withAddressUploadSlot("203.0.113.10", () => gate)
    const p2 = withAddressUploadSlot("203.0.113.10", () => gate)
    await expect(
      withAddressUploadSlot("203.0.113.10", async () => "third")
    ).rejects.toMatchObject({ status: 429 })
    release()
    await Promise.all([p1, p2])
  })

  it("Item 15: production startup refuses DEMO_DATA=1 and refuses when any of the 5 demo tables has a row", async () => {
    const prodEnv = {
      NODE_ENV: "production",
      DATABASE_URL: "postgres://user:StrongProdPass1234567890!@postgres:5432/pod",
      REDIS_URL: "redis://:StrongRedisPass1234567890!@redis:6379",
      JWT_SECRET: "a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8",
      COOKIE_SECRET: "z9y8x7w6v5u4t3s2r1q0p9o8n7m6l5k4j3i2",
      REVIEW_TOKEN_SECRET: "m1n2b3v4c5x6z7a8s9d0f1g2h3j4k5l6p7o8",
      REVALIDATE_SECRET: "q1w2e3r4t5y6u7i8o9p0a1s2d3f4g5h6j7k8",
      ASSET_SIGNING_SECRET: "l9k8j7h6g5f4d3s2a1p0o9i8u7y6t5r4e3w2",
      FULFIL_SIGNING_SECRET: "p1o2i3u4y5t6r7e8w9q0z1x2c3v4b5n6m7k8",
      MEILI_MASTER_KEY: "meili_master_9876543210abcdef9876543210",
      MEILI_INDEX_KEY: "meili_index_1234567890abcdef1234567890",
      MEILI_SEARCH_KEY: "meili_search_abcdef1234567890abcdef1234",
      ALLOW_DRY_FULFIL: "1",
      ALLOW_PLACEHOLDER_TAX: "1",
      ALLOW_PLACEHOLDER_COSTS: "1",
      ALLOW_NO_LIVE_PAYMENTS: "1",
      ALLOW_FILE_MAIL: "1",
      DEMO_DATA: "1",
    }

    expect(() =>
      assertProductionStartupConfig(prodEnv, { logSwitches: false })
    ).toThrow(ProductionConfigError)

    for (const table of DEMO_DATA_TABLES) {
      await expect(
        assertProductionNoDemoRows(
          { ...prodEnv, DEMO_DATA: "0" },
          async () => ({ [table]: 1 })
        )
      ).rejects.toThrow(ProductionConfigError)
    }
  })

  it("Items 16, 17, 18: admin review import rejects non-boolean approve, rejects remote photos, sets provenance=imported & verified=false", async () => {
    const createdRows: Array<Record<string, unknown>> = []
    const scope = {
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.QUERY) {
          return {
            async graph() {
              return { data: [{ id: "prod_1", handle: "garden-mug" }] }
            },
          }
        }
        if (key === REVIEWS_MODULE) {
          return {
            async listReviews(filter: { order_line_id: string }) {
              return createdRows.filter((r) => r.order_line_id === filter.order_line_id)
            },
            async createReviews(data: Record<string, unknown>) {
              const row = { id: `rev_${createdRows.length + 1}`, ...data }
              createdRows.push(row)
              return row
            },
          }
        }
        return { warn() {}, info() {} }
      },
    }

    // 1. approve: "false" (string) MUST return 400 (never coerced to true!)
    const resBadApprove = createMockRes()
    await adminReviewsPost(
      {
        body: {
          design_uid: "garden",
          template: "mug",
          rating: 5,
          author_name: "Alice",
          title: "Great mug",
          body: "Very nice ceramic mug with clear print.",
          source: "Etsy",
          external_id: "etsy-1",
          approve: "false",
        },
        scope,
      } as never,
      resBadApprove as never
    )
    expect(resBadApprove.getState().statusCode).toBe(400)

    // 2. Remote photo URL MUST return 400
    const resRemotePhoto = createMockRes()
    await adminReviewsPost(
      {
        body: {
          design_uid: "garden",
          template: "mug",
          rating: 5,
          author_name: "Alice",
          title: "Great mug",
          body: "Very nice ceramic mug with clear print.",
          source: "Etsy",
          external_id: "etsy-2",
          photo: "https://remote.example/img.jpg",
          approve: false,
        },
        scope,
      } as never,
      resRemotePhoto as never
    )
    expect(resRemotePhoto.getState().statusCode).toBe(400)

    // 3. Valid import creates provenance="imported" and verified=false; two reviews on same order_ref both import!
    for (const extId of ["etsy-ord1-mug", "etsy-ord1-orn"]) {
      const resOk = createMockRes()
      await adminReviewsPost(
        {
          body: {
            design_uid: "garden",
            template: "mug",
            rating: 5,
            author_name: "Alice",
            title: "Great gift",
            body: "Very nice ceramic gift with clear print.",
            source: "Etsy",
            external_id: extId,
            order_ref: "ETSY-SAME-ORDER",
            approve: false,
          },
          scope,
        } as never,
        resOk as never
      )
      expect(resOk.getState().statusCode).toBe(201)
      const payload = resOk.getState().body as { review: { verified: boolean; provenance: string } }
      expect(payload.review.verified).toBe(false)
      expect(payload.review.provenance).toBe("imported")
    }
    expect(createdRows).toHaveLength(2)
  })

  it("Item 19: helpful votes use HMAC-signed voter cookie or customer_id and reject unsigned spoofed tokens", async () => {
    process.env.REVIEW_TOKEN_SECRET = "test_review_secret_value_1234567890"
    const issued = issueSignedVoterCookie()
    expect(verifySignedVoterCookie(issued.cookieValue)).toBe(issued.voterId)
    expect(verifySignedVoterCookie("unsigned_client_value")).toBeNull()
    expect(verifySignedVoterCookie(`${issued.voterId}.${"0".repeat(64)}`)).toBeNull()

    const votes: Array<{ review_id: string; voter_hash: string }> = []
    const scope = {
      resolve(key: string) {
        if (key === REVIEWS_MODULE) {
          return {
            async listReviews() {
              return [{ id: "rev_1", status: "approved" }]
            },
            async listReviewHelpfulVotes(f: { review_id: string; voter_hash: string }) {
              return votes.filter(
                (v) => v.review_id === f.review_id && v.voter_hash === f.voter_hash
              )
            },
            async createReviewHelpfulVotes(v: { review_id: string; voter_hash: string }) {
              votes.push(v)
            },
            async countHelpfulVotesByReviewIds() {
              return new Map([["rev_1", votes.length]])
            },
          }
        }
        return {}
      },
    }

    // Unsigned cookie -> server issues new signed cookie and counts once
    const res1 = createMockRes()
    await helpfulPost(
      {
        params: { id: "rev_1" },
        headers: { cookie: "pod_voter=forged-value", host: "localhost:59000" },
        scope,
      } as never,
      res1 as never
    )
    const body1 = res1.getState().body as { added: boolean; voter_cookie?: string }
    expect(body1.added).toBe(true)
    expect(typeof body1.voter_cookie).toBe("string")
    expect(verifySignedVoterCookie(body1.voter_cookie)).not.toBeNull()

    // Replaying with the issued signed cookie -> already_voted: true
    const res2 = createMockRes()
    await helpfulPost(
      {
        params: { id: "rev_1" },
        headers: {
          cookie: `pod_voter=${encodeURIComponent(body1.voter_cookie!)}`,
          host: "localhost:59000",
        },
        scope,
      } as never,
      res2 as never
    )
    expect((res2.getState().body as { already_voted: boolean }).already_voted).toBe(true)

    // Signed-in customer votes by customer_id (deduped across sessions)
    const resCust1 = createMockRes()
    await helpfulPost(
      {
        params: { id: "rev_1" },
        headers: { host: "localhost:59000" },
        auth_context: { actor_type: "customer", actor_id: "cus_voter_1" },
        scope,
      } as never,
      resCust1 as never
    )
    expect((resCust1.getState().body as { added: boolean }).added).toBe(true)

    const resCust2 = createMockRes()
    await helpfulPost(
      {
        params: { id: "rev_1" },
        headers: { host: "localhost:59000" },
        auth_context: { actor_type: "customer", actor_id: "cus_voter_1" },
        scope,
      } as never,
      resCust2 as never
    )
    expect((resCust2.getState().body as { already_voted: boolean }).already_voted).toBe(true)
  })

  it("Item 20: aggregate breakdown keeps verified, real, and demo apart; product endpoint caps photos at 12 plus total", async () => {
    const bd = aggregateRowToBreakdown(
      {
        verified_count: 2,
        verified_rating_sum: 9,
        verified_s4: 1,
        verified_s5: 1,
        real_count: 3,
        real_rating_sum: 14,
        real_s4: 1,
        real_s5: 2,
        demo_count: 10,
        demo_rating_sum: 50,
        demo_s5: 10,
      },
      false
    )
    expect(bd.verified.count).toBe(2)
    expect(bd.verified.average).toBe(4.5)
    expect(bd.real.count).toBe(3)
    expect(bd.demo.count).toBe(10)
    expect(bd.display.count).toBe(3) // demo excluded when includeDemo=false

    const twentyPhotos = Array.from({ length: 20 }, (_, i) => ({
      url: `/api/uploads/podupl_photo_${i}`,
      review_id: `rev_${i}`,
      author_name: "Shopper",
      title: "Nice item",
    }))
    const res = createMockRes()
    await productReviewsGet(
      {
        params: { handle: "garden-mug" },
        query: { page: "1", limit: "5" },
        scope: {
          resolve(key: string) {
            if (key === REVIEWS_MODULE) {
              return {
                async getProductAggregateBreakdown() {
                  return bd
                },
                async listApprovedReviewsPaged() {
                  return {
                    reviews: [
                      {
                        id: "rev_1",
                        product_id: "prod_1",
                        product_handle: "garden-mug",
                        author_name: "Shopper",
                        rating: 5,
                        title: "Nice item",
                        body: "Lovely print",
                        photos: [],
                        verified: true,
                        provenance: "verified_order",
                        source: null,
                        source_url: null,
                        reviewed_at: null,
                        created_at: new Date(),
                      },
                    ],
                    total: 1,
                    page: 1,
                    limit: 5,
                  }
                },
                async listProductPhotosBounded() {
                  return { photos: twentyPhotos, total: 20 }
                },
                async listReviewAggregates() {
                  return [{ product_id: "prod_1", product_handle: "garden-mug" }]
                },
                async countHelpfulVotesByReviewIds() {
                  return new Map()
                },
              }
            }
            if (key === ContainerRegistrationKeys.QUERY) {
              return {
                async graph() {
                  return { data: [{ id: "prod_1", handle: "garden-mug" }] }
                },
              }
            }
            return {}
          },
        },
      } as never,
      res as never
    )
    const body = res.getState().body as { all_photos: unknown[]; total_photos: number }
    expect(body.all_photos).toHaveLength(12)
    expect(body.total_photos).toBe(20)
  })

  it("Item 21: deleteReviewArtifacts deletes all 450 votes without skipping any page", async () => {
    const remainingVotes = Array.from({ length: 450 }, (_, i) => ({ id: `rhv_${i}` }))
    const seenSkips: number[] = []

    const fakeService = Object.assign(
      Object.create(ReviewsModuleService.prototype) as ReviewsModuleService,
      {
        listReviewPhotos: async () => [],
        deleteReviewPhotos: async () => {},
        listReviewHelpfulVotes: async (
          _f: unknown,
          opts?: { skip?: number | null; take?: number | null }
        ) => {
          const skip = Number(opts?.skip ?? 0)
          const take = Number(opts?.take ?? 200)
          seenSkips.push(skip)
          return remainingVotes.slice(skip, skip + take)
        },
        deleteReviewHelpfulVotes: async (ids: string[]) => {
          const idSet = new Set(ids)
          for (let i = remainingVotes.length - 1; i >= 0; i -= 1) {
            if (idSet.has(remainingVotes[i].id)) remainingVotes.splice(i, 1)
          }
        },
      }
    )

    await fakeService.deleteReviewArtifacts("rev_450")
    expect(remainingVotes).toHaveLength(0)
    expect(seenSkips.every((s) => s === 0)).toBe(true)
    expect(seenSkips).toHaveLength(3) // 200 + 200 + 50
  })

  it("Item 22: support ticket honours Idempotency-Key and reports email_sent=false when mail provider fails", async () => {
    const tickets: Array<Record<string, unknown>> = []
    const scope = {
      resolve(key: string) {
        if (key === SUPPORT_MODULE) {
          return {
            async createSupportTicketAtomic(input: { data: Parameters<typeof computeSupportTicketPayloadFingerprint>[0] }) {
              const fp = computeSupportTicketPayloadFingerprint(input.data)
              const existing = tickets.find(
                (t) =>
                  t.email === input.data.email &&
                  t.idempotency_key === input.data.idempotency_key
              )
              if (existing) {
                if (existing.payload_fingerprint !== fp) {
                  throw new SupportTicketError(409, "Conflict")
                }
                return { ticket: existing, replayed: true }
              }
              const row = {
                id: `tkt_${tickets.length + 1}`,
                ticket_number: `SUP-TEST${tickets.length + 1}`,
                topic: input.data.topic,
                email: input.data.email,
                idempotency_key: input.data.idempotency_key,
                payload_fingerprint: fp,
                status: "new",
                email_sent: false,
                created_at: new Date(),
              }
              tickets.push(row)
              return { ticket: row, replayed: false }
            },
            async updateSupportTickets(data: Record<string, unknown>) {
              const t = tickets.find((x) => x.id === data.id)
              if (t) Object.assign(t, data)
              return t
            },
          }
        }
        if (key === Modules.NOTIFICATION) {
          return {
            async createNotifications() {
              throw new Error("SMTP connection refused")
            },
          }
        }
        return { warn() {} }
      },
    }

    const req = {
      headers: { "idempotency-key": "sup-idem-retry-123" },
      body: {
        topic: "damaged-item",
        email: "shopper@example.com",
        message: "The mug arrived with a cracked handle.",
      },
      scope,
    }

    const res1 = createMockRes()
    await supportTicketPost(req as never, res1 as never)
    expect(res1.getState().statusCode).toBe(201)
    expect((res1.getState().body as { email_sent: boolean }).email_sent).toBe(false)
    expect(tickets).toHaveLength(1)

    // Retry with same idempotency key does NOT create a second ticket
    const res2 = createMockRes()
    await supportTicketPost(req as never, res2 as never)
    expect(res2.getState().statusCode).toBe(200)
    expect((res2.getState().body as { idempotent_replay: boolean }).idempotent_replay).toBe(true)
    expect(tickets).toHaveLength(1)
  })

  it("Item 23: promo banner fails closed on missing/unknown status, expired campaign, exhausted budget, customer rules, and prod placeholder", () => {
    const now = new Date("2026-12-03T12:00:00Z")

    // Missing or unknown status -> FAIL CLOSED (false)
    expect(isMedusaPromotionActive({ code: "WELCOME10", status: undefined }, "WELCOME10", now)).toBe(false)
    expect(isMedusaPromotionActive({ code: "WELCOME10", status: null }, "WELCOME10", now)).toBe(false)
    expect(isMedusaPromotionActive({ code: "WELCOME10", status: "draft" }, "WELCOME10", now)).toBe(false)
    expect(isMedusaPromotionActive({ code: "WELCOME10", status: "mystery" }, "WELCOME10", now)).toBe(false)

    // Expired campaign -> false
    expect(
      isMedusaPromotionActive(
        {
          code: "WELCOME10",
          status: "active",
          campaign: { ends_at: "2026-12-01T00:00:00Z" },
        },
        "WELCOME10",
        now
      )
    ).toBe(false)

    // Exhausted budget -> false
    expect(
      isMedusaPromotionActive(
        {
          code: "WELCOME10",
          status: "active",
          campaign: { budget: { limit: 100, used: 100 } },
        },
        "WELCOME10",
        now
      )
    ).toBe(false)

    // Customer-restricted rule (won't apply to a plain guest cart) -> false
    expect(
      isMedusaPromotionActive(
        {
          code: "WELCOME10",
          status: "active",
          rules: [{ attribute: "customer_group_id", operator: "eq", values: ["vip"] }],
        },
        "WELCOME10",
        now
      )
    ).toBe(false)

    // Active plain promo -> true
    expect(
      isMedusaPromotionActive(
        {
          code: "WELCOME10",
          status: "active",
          application_method: { value: 10 },
          campaign: { starts_at: "2026-01-01T00:00:00Z", ends_at: "2027-01-01T00:00:00Z", budget: { limit: 100, used: 5 } },
        },
        "WELCOME10",
        now
      )
    ).toBe(true)

    // Placeholder promo never shows in production
    expect(
      isPromoBannerAllowedForEnv(
        { code: "WELCOME10", text: "10% off", start: "2026-01-01T00:00:00Z", end: "2027-01-01T00:00:00Z", placeholder: true },
        { NODE_ENV: "production" },
        now
      )
    ).toBe(false)
  })
})
