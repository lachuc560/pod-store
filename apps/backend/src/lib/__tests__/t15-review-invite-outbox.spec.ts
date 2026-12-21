import { randomBytes } from "node:crypto"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { KnexQueryLike } from "../upload-attachments"
import { POST as checkEligibilityPost } from "../../api/store/pod/reviews/check-eligibility/route"
import { REVIEWS_MODULE } from "../../modules/reviews"
import {
  processPendingReviewInviteRequests,
  REVIEW_INVITE_REQUEST_ID,
  REVIEW_INVITE_REQUEST_KIND,
} from "../../modules/reviews/invite-outbox"

async function openPg(): Promise<{ pg: KnexQueryLike; close: () => Promise<void> }> {
  const req = createRequire(__filename)
  const frameworkPath = req.resolve("@medusajs/framework")
  const pgMod = req(req.resolve("pg", { paths: [frameworkPath] })) as {
    Pool: new (opts: { connectionString: string; max?: number }) => {
      query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>
      end(): Promise<void>
    }
  }
  const dbUrl =
    process.env.DATABASE_URL || "postgres://podstore:podstore_dev@127.0.0.1:55433/podstore"
  const pool = new pgMod.Pool({ connectionString: dbUrl, max: 4 })
  const pg: KnexQueryLike = {
    async raw(sql: string, bindings: unknown[] = []) {
      let idx = 0
      const pgSql = sql.replace(/\?/g, () => `$${++idx}`)
      const res = await pool.query(pgSql, bindings)
      return { rows: res.rows }
    },
  }
  return { pg, close: () => pool.end() }
}

function createMockRes() {
  const state: { statusCode: number; body: unknown; headers: Record<string, string> } = {
    statusCode: 200,
    body: null,
    headers: {},
  }
  return {
    setHeader(name: string, val: string) {
      state.headers[name.toLowerCase()] = val
    },
    status(code: number) {
      state.statusCode = code
      return this
    },
    json(payload: unknown) {
      state.body = payload
      return this
    },
    getState() {
      return state
    },
  }
}

describe("N18: durable review_invite_request outbox surviving worker restart", () => {
  let pg: KnexQueryLike
  let closePg: () => Promise<void>

  beforeAll(async () => {
    const opened = await openPg()
    pg = opened.pg
    closePg = opened.close
  })

  afterAll(async () => {
    await closePg?.()
  })

  it("route contains no setImmediate and no silent catch", () => {
    const routeSrc = readFileSync(
      resolve(__dirname, "../../api/store/pod/reviews/check-eligibility/route.ts"),
      "utf8"
    )
    expect(routeSrc).not.toMatch(/\bsetImmediate\b/)
    expect(routeSrc).not.toMatch(/scheduleBackgroundJob/)
    expect(routeSrc).not.toMatch(/\.catch\s*\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/)
  })

  it("writes one neutral outbox row before answering; after killing and restarting the worker, email is sent exactly once (and ineligible requests are dropped)", async () => {
    process.env.REVIEW_TOKEN_SECRET =
      process.env.REVIEW_TOKEN_SECRET || "t15-review-token-secret-0123456789abcdef"

    const suffix = randomBytes(4).toString("hex")
    const validOrderNum = `#88${parseInt(suffix.slice(0, 4), 16) % 9000 + 1000}`
    const validDisplayId = Number(validOrderNum.slice(1))
    const bogusOrderNum = `#99${parseInt(suffix.slice(4, 8), 16) % 9000 + 1000}`
    const orderId = `order_t15_n18_${suffix}`
    const orderLineId = `ordli_t15_n18_${suffix}`
    const productId = `prod_t15_n18_${suffix}`
    const buyerEmail = `buyer-${suffix}@example.com`
    const bogusEmail = `nobody-${suffix}@example.com`

    const sentEmails: Array<{ to: string; template: string; data: Record<string, unknown> }> = []

    const buildContainer = (label: "request-server" | "restarted-worker") => ({
      label,
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.PG_CONNECTION) return pg
        if (key === ContainerRegistrationKeys.QUERY) {
          return {
            async graph(args: { filters?: { display_id?: number; id?: string } }) {
              if (args.filters?.display_id === validDisplayId || args.filters?.id === orderId) {
                return {
                  data: [
                    {
                      id: orderId,
                      display_id: validDisplayId,
                      customer_id: null,
                      email: buyerEmail,
                      status: "completed",
                      fulfillment_status: "delivered",
                      canceled_at: null,
                      fulfillments: [
                        {
                          id: `ful_${suffix}`,
                          delivered_at: new Date(Date.now() - 3600_000).toISOString(),
                          canceled_at: null,
                          items: [{ line_item_id: orderLineId, quantity: 1 }],
                        },
                      ],
                      items: [
                        {
                          id: orderLineId,
                          title: "Garden Keepsake Mug",
                          product_id: productId,
                          product_handle: "garden-keepsake-mug",
                          metadata: null,
                        },
                      ],
                    },
                  ],
                }
              }
              return { data: [] }
            },
          }
        }
        if (key === REVIEWS_MODULE) {
          return {
            async listReviews() {
              return []
            },
          }
        }
        if (key === Modules.NOTIFICATION) {
          return {
            async createNotifications(input: {
              to: string
              template: string
              data: Record<string, unknown>
            }) {
              sentEmails.push(input)
              return input
            },
          }
        }
        throw new Error(`Not registered: ${key}`)
      },
    })

    try {
      // 1. Request server handles BOTH a real eligible order and a non-existent order
      const requestServerScope = buildContainer("request-server")

      const resValid = createMockRes()
      await checkEligibilityPost(
        {
          body: {
            order_number: validOrderNum,
            email: buyerEmail,
            product_handle: "garden-keepsake-mug",
          },
          scope: requestServerScope,
        } as never,
        resValid as never
      )

      const resBogus = createMockRes()
      await checkEligibilityPost(
        {
          body: {
            order_number: bogusOrderNum,
            email: bogusEmail,
            product_handle: "garden-keepsake-mug",
          },
          scope: requestServerScope,
        } as never,
        resBogus as never
      )

      // Both answers are identical neutral acknowledgements, and ZERO emails have been sent yet
      expect(resValid.getState().statusCode).toBe(200)
      expect(resBogus.getState().statusCode).toBe(200)
      expect(resBogus.getState().body).toEqual(resValid.getState().body)
      expect(sentEmails).toHaveLength(0)

      // Both neutral rows are durably persisted in fulfil_email_outbox BEFORE the response
      const queued = await pg.raw(
        `select "id", "order_id", "customer_email", "status", "payload_json"
         from "fulfil_email_outbox"
         where "request_id" = ? and "order_id" in (?, ?) and "deleted_at" is null
         order by "created_at" asc`,
        [REVIEW_INVITE_REQUEST_ID, validOrderNum, bogusOrderNum]
      )
      expect(queued.rows).toHaveLength(2)
      for (const row of queued.rows || []) {
        expect(row.status).toBe("pending")
        const payload = row.payload_json as Record<string, unknown>
        expect(payload.kind).toBe(REVIEW_INVITE_REQUEST_KIND)
        expect(typeof payload.requested_at).toBe("string")
      }

      // 2. Simulate killing the worker between answer and send: discard requestServerScope,
      //    create a brand-new restartedWorkerScope with zero in-memory state, and process outbox.
      const restartedWorkerScope = buildContainer("restarted-worker")
      const run1 = await processPendingReviewInviteRequests(restartedWorkerScope as never)

      expect(run1.processed).toBeGreaterThanOrEqual(2)
      expect(run1.sent).toBe(1)
      expect(run1.dropped).toBeGreaterThanOrEqual(1)
      expect(run1.failed).toBe(0)
      expect(sentEmails).toHaveLength(1)
      expect(sentEmails[0].to).toBe(buyerEmail)
      expect(sentEmails[0].template).toBe("review-invite")

      // Verify persisted statuses: valid row = 'sent', ineligible row = 'dropped'
      const after = await pg.raw(
        `select "order_id", "status", "sent_at"
         from "fulfil_email_outbox"
         where "request_id" = ? and "order_id" in (?, ?) and "deleted_at" is null`,
        [REVIEW_INVITE_REQUEST_ID, validOrderNum, bogusOrderNum]
      )
      const byOrder = new Map((after.rows || []).map((r) => [String(r.order_id), r]))
      expect(byOrder.get(validOrderNum)?.status).toBe("sent")
      expect(byOrder.get(validOrderNum)?.sent_at).toBeTruthy()
      expect(byOrder.get(bogusOrderNum)?.status).toBe("dropped")

      // 3. Re-running the worker sends nothing again (email sent strictly ONCE)
      const run2 = await processPendingReviewInviteRequests(restartedWorkerScope as never)
      expect(run2.sent).toBe(0)
      expect(sentEmails).toHaveLength(1)
    } finally {
      await pg.raw(
        `delete from "fulfil_email_outbox" where "request_id" = ? and "order_id" in (?, ?)`,
        [REVIEW_INVITE_REQUEST_ID, validOrderNum, bogusOrderNum]
      )
      await pg.raw(`delete from "pod_review_invite" where "order_line_id" = ?`, [orderLineId])
    }
  })
})
