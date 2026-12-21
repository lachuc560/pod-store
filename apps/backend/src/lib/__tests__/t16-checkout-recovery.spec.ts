import { createHash, randomBytes } from "node:crypto"
import { createRequire } from "node:module"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { POST as checkoutCompletePost } from "../../api/store/pod/checkout/complete/route"
import { cleanupAbandonedUploads } from "../../jobs/cleanup-abandoned-uploads"
import { config as reconcileJobConfig } from "../../jobs/reconcile-post-order-tasks"
import { POD_MODULE } from "../../modules/pod"
import {
  claimPostOrderTask,
  ensurePostOrderTask,
  finishClaimedPostOrderTask,
  POST_ORDER_TASK_NAMES,
  reconcileMissingPostOrderTasks,
  runSinglePostOrderTask,
} from "../post-order-tasks"
import type { KnexQueryLike } from "../upload-attachments"

const DATABASE_URL =
  process.env.DATABASE_URL || "postgres://podstore:podstore_dev@127.0.0.1:55433/podstore"

interface PgClientLike {
  query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>
  release(): void
}

interface PgPoolLike {
  query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>
  connect(): Promise<PgClientLike>
  end(): Promise<void>
}

function toDollarSql(sql: string): string {
  let idx = 0
  return sql.replace(/\?/g, () => `$${++idx}`)
}

function createPgKnexAdapter(pool: PgPoolLike): KnexQueryLike {
  return {
    async raw(sql: string, bindings: unknown[] = []) {
      const res = await pool.query(toDollarSql(sql), bindings)
      return { rows: res.rows }
    },
  }
}

function createMockRes() {
  const headers: Record<string, string | string[]> = {}
  let statusCode = 200
  let jsonBody: Record<string, unknown> | null = null
  return {
    setHeader(k: string, v: string | string[]) {
      headers[k.toLowerCase()] = v
    },
    status(code: number) {
      statusCode = code
      return this
    },
    json(body: Record<string, unknown>) {
      jsonBody = body
      return this
    },
    getState() {
      return { statusCode, body: jsonBody, headers }
    },
  }
}

function uid(prefix: string): string {
  return `${prefix}_t16${randomBytes(8).toString("hex")}`
}

function hashSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex")
}

let pool: PgPoolLike
let pg: KnexQueryLike
const prevCookieSecret = process.env.COOKIE_SECRET

beforeAll(async () => {
  if (!process.env.COOKIE_SECRET) {
    process.env.COOKIE_SECRET = "t16_test_cookie_secret_0123456789abcdef0123456789"
  }
  const req = createRequire(__filename)
  const frameworkPath = req.resolve("@medusajs/framework")
  const pgMod = req(req.resolve("pg", { paths: [frameworkPath] })) as {
    Pool: new (opts: { connectionString: string; max?: number }) => PgPoolLike
  }
  pool = new pgMod.Pool({ connectionString: DATABASE_URL, max: 24 })
  pg = createPgKnexAdapter(pool)
  await pg.raw("SELECT 1")
})

afterAll(async () => {
  if (prevCookieSecret === undefined) delete process.env.COOKIE_SECRET
  else process.env.COOKIE_SECRET = prevCookieSecret
  if (pool) await pool.end()
})

describe("T16 N23: completed-order recovery ownership & fail-closed (real Postgres)", () => {
  it("refuses wrong secret, missing secret, other customer, and query failure; allows rightful guest and rightful customer", async () => {
    const guestCartId = uid("cart")
    const guestOrderId = uid("order")
    const guestSecret = randomBytes(32).toString("hex")
    const wrongSecret = randomBytes(32).toString("hex")

    const custCartId = uid("cart")
    const custOrderId = uid("order")
    const custSecret = randomBytes(32).toString("hex")
    const ownerCustomerId = uid("cus")
    const otherCustomerId = uid("cus")

    const idemStore = new Map<string, Record<string, unknown>>()
    const createdIds: { carts: string[]; orders: string[] } = {
      carts: [guestCartId, custCartId],
      orders: [guestOrderId, custOrderId],
    }

    await pg.raw(
      `insert into "cart" ("id", "currency_code", "email", "metadata", "created_at", "updated_at")
       values (?, 'usd', 'guest-n23@example.com', ?::jsonb, now(), now())`,
      [guestCartId, JSON.stringify({ _checkout_secret_hash: hashSecret(guestSecret) })]
    )
    await pg.raw(
      `insert into "order" ("id", "customer_id", "email", "currency_code", "status", "is_draft_order", "created_at", "updated_at")
       values (?, null, 'guest-n23@example.com', 'usd', 'pending', false, now(), now())`,
      [guestOrderId]
    )
    await pg.raw(
      `insert into "order_cart" ("id", "order_id", "cart_id", "created_at", "updated_at")
       values (?, ?, ?, now(), now())`,
      [uid("oc"), guestOrderId, guestCartId]
    )

    await pg.raw(
      `insert into "cart" ("id", "customer_id", "currency_code", "email", "metadata", "created_at", "updated_at")
       values (?, ?, 'usd', 'cust-n23@example.com', ?::jsonb, now(), now())`,
      [custCartId, ownerCustomerId, JSON.stringify({ _checkout_secret_hash: hashSecret(custSecret) })]
    )
    await pg.raw(
      `insert into "order" ("id", "customer_id", "email", "currency_code", "status", "is_draft_order", "created_at", "updated_at")
       values (?, ?, 'cust-n23@example.com', 'usd', 'pending', false, now(), now())`,
      [custOrderId, ownerCustomerId]
    )
    await pg.raw(
      `insert into "order_cart" ("id", "order_id", "cart_id", "created_at", "updated_at")
       values (?, ?, ?, now(), now())`,
      [uid("oc"), custOrderId, custCartId]
    )

    const buildScope = (opts?: { failOwnershipQuery?: boolean }) => {
      const pgForScope: KnexQueryLike = opts?.failOwnershipQuery
        ? {
            async raw(sql: string, bindings: unknown[] = []) {
              if (/from\s+"order"|from\s+"cart"/i.test(sql)) {
                throw new Error("simulated postgres ownership query failure")
              }
              return pg.raw(sql, bindings)
            },
          }
        : pg

      const queryGraph = {
        async graph(input: { entity: string; filters?: Record<string, unknown> }) {
          if (opts?.failOwnershipQuery && (input.entity === "order" || input.entity === "cart")) {
            throw new Error("simulated query graph failure")
          }
          if (input.entity === "order") {
            const oid = String(input.filters?.id || "")
            const r = await pg.raw(
              `select "id", "customer_id", "email", "currency_code", "created_at"
               from "order" where "id" = ? and "deleted_at" is null limit 1`,
              [oid]
            )
            const row = r.rows?.[0]
            return {
              data: row
                ? [
                    {
                      id: row.id,
                      customer_id: row.customer_id,
                      display_id: 9001,
                      email: row.email,
                      currency_code: row.currency_code,
                      created_at: row.created_at,
                      subtotal: 25,
                      total: 30,
                      shipping_total: 5,
                      tax_total: 0,
                      discount_total: 0,
                      items: [],
                    },
                  ]
                : [],
            }
          }
          if (input.entity === "cart") {
            const cid = String(input.filters?.id || "")
            const r = await pg.raw(
              `select "id", "customer_id", "metadata" from "cart" where "id" = ? and "deleted_at" is null limit 1`,
              [cid]
            )
            return { data: r.rows || [] }
          }
          return { data: [] }
        },
      }

      const podService = {
        async listPodIdempotencyKeys(filter: { composite_key?: string }) {
          return filter.composite_key && idemStore.has(filter.composite_key)
            ? [idemStore.get(filter.composite_key)]
            : []
        },
        async createPodIdempotencyKeys(row: { composite_key: string } & Record<string, unknown>) {
          idemStore.set(row.composite_key, row)
          return row
        },
        async listPodUploads() {
          return []
        },
        async listPodOrderEmails() {
          return [{ id: "already_sent" }]
        },
      }

      return {
        resolve(key: string) {
          if (key === ContainerRegistrationKeys.PG_CONNECTION) return pgForScope
          if (key === ContainerRegistrationKeys.QUERY) return queryGraph
          if (key === POD_MODULE) return podService
          if (key === ContainerRegistrationKeys.LOGGER) {
            return { info: () => {}, warn: () => {}, error: () => {} }
          }
          throw new Error(`Not registered: ${key}`)
        },
      }
    }

    const callComplete = async (params: {
      cartId: string
      checkoutSecret?: string
      customerId?: string
      failOwnershipQuery?: boolean
      idemKey?: string
    }) => {
      const res = createMockRes()
      const headers: Record<string, string> = {}
      if (params.checkoutSecret) headers["x-cart-checkout-secret"] = params.checkoutSecret
      if (params.idemKey) headers["idempotency-key"] = params.idemKey
      const req = {
        body: {
          cart_id: params.cartId,
          provider_id: "pp_manual-test_dev",
        },
        headers,
        scope: buildScope({ failOwnershipQuery: params.failOwnershipQuery }),
        ...(params.customerId
          ? { auth_context: { actor_type: "customer", actor_id: params.customerId } }
          : {}),
      } as unknown as MedusaRequest
      await checkoutCompletePost(req, res as unknown as MedusaResponse)
      return res.getState()
    }

    try {
      // 1. Missing secret on guest order -> refused, no order data, no access_token
      const missingRes = await callComplete({ cartId: guestCartId })
      expect(missingRes.statusCode).toBe(403)
      expect(missingRes.body?.order).toBeUndefined()
      expect(missingRes.body?.order_id).toBeUndefined()
      expect(missingRes.body?.access_token).toBeUndefined()
      expect(typeof missingRes.body?.error).toBe("string")

      // 2. Wrong secret on guest order -> refused, no order data, no access_token
      const wrongRes = await callComplete({ cartId: guestCartId, checkoutSecret: wrongSecret })
      expect(wrongRes.statusCode).toBe(403)
      expect(wrongRes.body?.order).toBeUndefined()
      expect(wrongRes.body?.order_id).toBeUndefined()
      expect(wrongRes.body?.access_token).toBeUndefined()

      // 3. Other customer on customer order (even if carrying secret) -> refused
      const otherCustRes = await callComplete({
        cartId: custCartId,
        customerId: otherCustomerId,
        checkoutSecret: custSecret,
      })
      expect(otherCustRes.statusCode).toBe(403)
      expect(otherCustRes.body?.order).toBeUndefined()
      expect(otherCustRes.body?.order_id).toBeUndefined()
      expect(otherCustRes.body?.access_token).toBeUndefined()

      // 4. Query failure during ownership check -> fails closed (refused, generic error, no order data, no token)
      const failGuestRes = await callComplete({
        cartId: guestCartId,
        checkoutSecret: guestSecret,
        failOwnershipQuery: true,
      })
      expect(failGuestRes.statusCode).toBe(403)
      expect(failGuestRes.body?.order).toBeUndefined()
      expect(failGuestRes.body?.order_id).toBeUndefined()
      expect(failGuestRes.body?.access_token).toBeUndefined()
      expect(String(failGuestRes.body?.error || "")).not.toMatch(/postgres|simulated/i)

      const failCustRes = await callComplete({
        cartId: custCartId,
        customerId: ownerCustomerId,
        checkoutSecret: custSecret,
        failOwnershipQuery: true,
      })
      expect(failCustRes.statusCode).toBe(403)
      expect(failCustRes.body?.order).toBeUndefined()
      expect(failCustRes.body?.access_token).toBeUndefined()

      // 5. Rightful guest recovers the exact same order
      const okGuestRes = await callComplete({
        cartId: guestCartId,
        checkoutSecret: guestSecret,
      })
      expect(okGuestRes.statusCode).toBe(200)
      expect(okGuestRes.body?.type).toBe("order")
      expect(okGuestRes.body?.order_id).toBe(guestOrderId)
      expect(okGuestRes.body?.access_token).toBeTruthy()

      // 6. Rightful customer recovers the exact same order
      const okCustRes = await callComplete({
        cartId: custCartId,
        customerId: ownerCustomerId,
        checkoutSecret: custSecret,
      })
      expect(okCustRes.statusCode).toBe(200)
      expect(okCustRes.body?.type).toBe("order")
      expect(okCustRes.body?.order_id).toBe(custOrderId)
      expect(okCustRes.body?.access_token).toBeTruthy()
    } finally {
      await pg.raw(`delete from "post_order_task" where "order_id" = any(?)`, [createdIds.orders])
      await pg.raw(`delete from "order_cart" where "cart_id" = any(?)`, [createdIds.carts])
      await pg.raw(`delete from "order" where "id" = any(?)`, [createdIds.orders])
      await pg.raw(`delete from "cart" where "id" = any(?)`, [createdIds.carts])
    }
  })
})

describe("T16 N25: atomic post-order task claim & terminal done (real Postgres)", () => {
  it("20 parallel runners on one task execute the side effect exactly once and never overwrite done", async () => {
    const orderId = uid("order")
    const cartId = uid("cart")
    const scope = {
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.PG_CONNECTION) return pg
        if (key === ContainerRegistrationKeys.LOGGER) {
          return { info: () => {}, warn: () => {}, error: () => {} }
        }
        throw new Error(`Not registered: ${key}`)
      },
    }

    try {
      const taskRow = await ensurePostOrderTask(scope, {
        orderId,
        cartId,
        task: "send_confirmation_email",
        payload: { cart_id: cartId, email: "parallel-n25@example.com" },
      })

      let sideEffectCount = 0
      const runners = Array.from({ length: 20 }, () =>
        runSinglePostOrderTask(scope, taskRow, {
          executors: {
            sendConfirmationEmail: async () => {
              sideEffectCount += 1
              await new Promise((r) => setTimeout(r, 30))
            },
          },
        })
      )

      await Promise.all(runners)
      expect(sideEffectCount).toBe(1)

      const dbRow = await pg.raw(
        `select "status", "attempts" from "post_order_task" where "id" = ?`,
        [taskRow.id]
      )
      expect(dbRow.rows?.[0]?.status).toBe("done")
      expect(Number(dbRow.rows?.[0]?.attempts)).toBe(1)

      // Calling again with stale pending snapshot and failing executor MUST NOT overwrite done
      const afterDone = await runSinglePostOrderTask(scope, taskRow, {
        executors: {
          sendConfirmationEmail: async () => {
            sideEffectCount += 1
            throw new Error("should never run or overwrite done")
          },
        },
      })
      expect(sideEffectCount).toBe(1)
      expect(afterDone.status).toBe("done")
      const dbRowAfter = await pg.raw(
        `select "status", "attempts" from "post_order_task" where "id" = ?`,
        [taskRow.id]
      )
      expect(dbRowAfter.rows?.[0]?.status).toBe("done")
    } finally {
      await pg.raw(`delete from "post_order_task" where "order_id" = ?`, [orderId])
    }
  })
})

describe("T16 N24: reconciliation job recovers orders missing post_order_task rows (real Postgres)", () => {
  it("creates missing tasks for orders in the last 48h, runs them to done, and is idempotent on repeat", async () => {
    expect(reconcileJobConfig.schedule).toBe("*/5 * * * *")

    const orderId = uid("order")
    const cartId = uid("cart")
    const oldOrderId = uid("order")

    await pg.raw(
      `insert into "cart" ("id", "currency_code", "email", "created_at", "updated_at")
       values (?, 'usd', 'reconcile-n24@example.com', now(), now())`,
      [cartId]
    )
    await pg.raw(
      `insert into "order" ("id", "customer_id", "email", "currency_code", "status", "is_draft_order", "created_at", "updated_at")
       values (?, null, 'reconcile-n24@example.com', 'usd', 'pending', false, now(), now())`,
      [orderId]
    )
    await pg.raw(
      `insert into "order_cart" ("id", "order_id", "cart_id", "created_at", "updated_at")
       values (?, ?, ?, now(), now())`,
      [uid("oc"), orderId, cartId]
    )
    // Order older than 48h must NOT be touched by the 48h reconciliation window
    await pg.raw(
      `insert into "order" ("id", "customer_id", "email", "currency_code", "status", "is_draft_order", "created_at", "updated_at")
       values (?, null, 'old-n24@example.com', 'usd', 'pending', false, now() - interval '72 hours', now() - interval '72 hours')`,
      [oldOrderId]
    )

    // Ensure no task rows exist for this order (simulate crash after order creation / deleted rows)
    await pg.raw(`delete from "post_order_task" where "order_id" = ?`, [orderId])

    const executed: string[] = []
    const scope = {
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.PG_CONNECTION) return pg
        if (key === ContainerRegistrationKeys.LOGGER) {
          return { info: () => {}, warn: () => {}, error: () => {} }
        }
        throw new Error(`Not registered: ${key}`)
      },
    }

    const executors = {
      bindUploads: async (ctx: { orderId: string }) => {
        if (ctx.orderId === orderId) executed.push("bind_uploads")
      },
      sendConfirmationEmail: async (id: string) => {
        if (id === orderId) executed.push("send_confirmation_email")
      },
      loadConfirmation: async (id: string) => {
        if (id === orderId) executed.push("load_confirmation")
        return {
          order_id: id,
          order_number: "#9999",
          placed_at: new Date().toISOString(),
          email: "reconcile-n24@example.com",
          store_name: "POD Store",
          store_url: "http://localhost:58000",
          currency: "USD",
          subtotal: 25,
          discount_total: 0,
          discount_codes: [],
          shipping_total: 5,
          tax_total: 0,
          tax_placeholder: false,
          total: 30,
          shipping_address: null,
          delivery: null,
          payment_method_label: "Test payment (manual-test)",
          returns_statement: null,
          items: [],
        }
      },
    }

    try {
      const firstRun = await reconcileMissingPostOrderTasks(scope, {
        orderIds: [orderId, oldOrderId],
        executors,
      })
      expect(firstRun.orders_reconciled).toBe(1)
      expect(firstRun.tasks_created).toBe(POST_ORDER_TASK_NAMES.length)
      expect(firstRun.tasks_completed).toBe(POST_ORDER_TASK_NAMES.length)

      const rows = await pg.raw(
        `select "task", "status", "attempts"
         from "post_order_task"
         where "order_id" = ? and "deleted_at" is null
         order by "task" asc`,
        [orderId]
      )
      expect(rows.rows?.length).toBe(POST_ORDER_TASK_NAMES.length)
      for (const r of rows.rows || []) {
        expect(r.status).toBe("done")
        expect(Number(r.attempts)).toBe(1)
      }
      expect(executed.sort()).toEqual([...POST_ORDER_TASK_NAMES].sort())

      // Older-than-48h order was NOT reconciled
      const oldRows = await pg.raw(
        `select "id" from "post_order_task" where "order_id" = ?`,
        [oldOrderId]
      )
      expect(oldRows.rows?.length || 0).toBe(0)

      // Running reconciliation a second time creates nothing new and does not re-execute
      const secondRun = await reconcileMissingPostOrderTasks(scope, {
        orderIds: [orderId, oldOrderId],
        executors,
      })
      expect(secondRun.orders_reconciled).toBe(0)
      expect(secondRun.tasks_created).toBe(0)
      expect(executed.length).toBe(POST_ORDER_TASK_NAMES.length)
    } finally {
      await pg.raw(`delete from "post_order_task" where "order_id" = any(?)`, [[orderId, oldOrderId]])
      await pg.raw(`delete from "order_cart" where "cart_id" = ?`, [cartId])
      await pg.raw(`delete from "order" where "id" = any(?)`, [[orderId, oldOrderId]])
      await pg.raw(`delete from "cart" where "id" = ?`, [cartId])
    }
  })

  it("N25 lease expiry: stale running task (>5m) can be reclaimed, and stale claim_token cannot overwrite done", async () => {
    const orderId = uid("order")
    const scope = {
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.PG_CONNECTION) return pg
        throw new Error(`Not registered: ${key}`)
      },
    }

    try {
      const task = await ensurePostOrderTask(scope, {
        orderId,
        cartId: null,
        task: "bind_uploads",
      })
      const t0 = new Date("2026-12-04T00:00:00.000Z")
      const claim1 = await claimPostOrderTask(scope, task.id, { now: t0 })
      expect(claim1.claimed).toBe(true)
      if (!claim1.claimed) return

      // Within 5m lease: second runner cannot claim
      const claimWithinLease = await claimPostOrderTask(scope, task.id, {
        now: new Date(t0.getTime() + 4 * 60 * 1000),
      })
      expect(claimWithinLease.claimed).toBe(false)

      // After 5m lease: second runner reclaims with a new claim_token
      const claim2 = await claimPostOrderTask(scope, task.id, {
        now: new Date(t0.getTime() + 6 * 60 * 1000),
      })
      expect(claim2.claimed).toBe(true)
      if (!claim2.claimed) return
      expect(claim2.claimToken).not.toBe(claim1.claimToken)

      // Runner 2 finishes with done
      const doneOk = await finishClaimedPostOrderTask(scope, {
        id: task.id,
        claimToken: claim2.claimToken,
        status: "done",
        attempts: 1,
        last_error: null,
        completed_at: new Date(),
      })
      expect(doneOk).toBe(true)

      // Runner 1 wakes up late and tries to mark pending/failed with its stale token -> rejected; done preserved
      const staleOverwrite = await finishClaimedPostOrderTask(scope, {
        id: task.id,
        claimToken: claim1.claimToken,
        status: "pending",
        attempts: 1,
        last_error: "late failure from runner 1",
        completed_at: null,
      })
      expect(staleOverwrite).toBe(false)

      const dbRow = await pg.raw(`select "status", "last_error" from "post_order_task" where "id" = ?`, [
        task.id,
      ])
      expect(dbRow.rows?.[0]?.status).toBe("done")
      expect(dbRow.rows?.[0]?.last_error).toBeNull()
    } finally {
      await pg.raw(`delete from "post_order_task" where "order_id" = ?`, [orderId])
    }
  })
})

describe("T16 N27: stale deleting upload recovery and idempotent storage deletion (real Postgres)", () => {
  it("retries rows left in deleting for >15 minutes after a failed first deletion, and treats missing storage files as deleted", async () => {
    const uploadId = uid("podupl")
    const missingUploadId = uid("podupl")
    const storageKey = `pod-upload-t16-${randomBytes(6).toString("hex")}.jpg`
    const missingStorageKey = `pod-upload-t16-missing-${randomBytes(6).toString("hex")}.jpg`
    const ownerToken = randomBytes(32).toString("hex")

    const oldCreatedAt = new Date(Date.now() - 48 * 60 * 60 * 1000)

    await pg.raw(
      `insert into "pod_upload"
         ("id", "storage_key", "byte_size", "width", "height", "content_type", "owner_token", "status", "purpose", "created_at", "updated_at")
       values
         (?, ?, 1024, 800, 800, 'image/jpeg', ?, 'ready', 'personalisation', ?, ?),
         (?, ?, 1024, 800, 800, 'image/jpeg', ?, 'ready', 'personalisation', ?, ?)`,
      [
        uploadId,
        storageKey,
        ownerToken,
        oldCreatedAt,
        oldCreatedAt,
        missingUploadId,
        missingStorageKey,
        ownerToken,
        oldCreatedAt,
        oldCreatedAt,
      ]
    )

    const attemptsByKey = new Map<string, number>()
    const fileService = {
      async deleteFiles(keys: string[]) {
        for (const k of keys) {
          const n = (attemptsByKey.get(k) || 0) + 1
          attemptsByKey.set(k, n)
          if (k === storageKey && n === 1) {
            throw new Error("transient S3 503 storage outage")
          }
          if (k === missingStorageKey) {
            const err = new Error("ENOENT: no such file or directory") as Error & { code?: string }
            err.code = "ENOENT"
            throw err
          }
        }
      },
    }

    const scope = {
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.PG_CONNECTION) return pg
        if (key === Modules.FILE) return fileService
        if (key === ContainerRegistrationKeys.LOGGER) {
          return { info: () => {}, warn: () => {}, error: () => {} }
        }
        throw new Error(`Not registered: ${key}`)
      },
    }

    try {
      const t0 = Date.now()
      // 1. First cleanup run: missingStorageKey hits ENOENT (must count as deleted!), storageKey fails transiently (left in deleting)
      await cleanupAbandonedUploads(scope, t0)

      const missingAfter1 = await pg.raw(`select "id" from "pod_upload" where "id" = ?`, [
        missingUploadId,
      ])
      expect(missingAfter1.rows?.length || 0).toBe(0)

      const failedAfter1 = await pg.raw(
        `select "status" from "pod_upload" where "id" = ?`,
        [uploadId]
      )
      expect(failedAfter1.rows?.[0]?.status).toBe("deleting")
      expect(attemptsByKey.get(storageKey)).toBe(1)

      // 2. Run 5 minutes later (< 15m lease): still held, not yet retried
      await cleanupAbandonedUploads(scope, t0 + 5 * 60 * 1000)
      expect(attemptsByKey.get(storageKey)).toBe(1)

      // 3. Run 16 minutes later (> 15m lease): stale deleting row is reclaimed, deleted from storage, and removed from DB
      await cleanupAbandonedUploads(scope, t0 + 16 * 60 * 1000)
      expect(attemptsByKey.get(storageKey)).toBe(2)

      const afterRetry = await pg.raw(`select "id" from "pod_upload" where "id" = ?`, [uploadId])
      expect(afterRetry.rows?.length || 0).toBe(0)
    } finally {
      await pg.raw(`delete from "pod_upload" where "id" = any(?)`, [[uploadId, missingUploadId]])
    }
  })
})
