import { createHash, randomBytes } from "node:crypto"
import { createRequire } from "node:module"
import path from "node:path"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { JobLoader } from "@medusajs/framework/jobs"
import { WorkflowManager, WorkflowScheduler } from "@medusajs/framework/orchestration"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import * as middlewaresModule from "../../api/middlewares"
import { parseBatchAddBody } from "../../api/store/pod/carts/[id]/items/route"
import { parseUpdateLineBody } from "../../api/store/pod/carts/[id]/items/[lineId]/route"
import { POST as checkoutCompletePost } from "../../api/store/pod/checkout/complete/route"
import * as captureAuthorizedPaymentsMod from "../../jobs/capture-authorized-payments"
import * as cleanupAbandonedUploadsMod from "../../jobs/cleanup-abandoned-uploads"
import * as cleanupDeliveredOrderUploadsMod from "../../jobs/cleanup-delivered-order-uploads"
import * as processEmailOutboxMod from "../../jobs/process-email-outbox"
import * as reconcileOrphanUploadsMod from "../../jobs/reconcile-orphan-uploads"
import * as reconcilePostOrderTasksMod from "../../jobs/reconcile-post-order-tasks"
import * as reconcileSearchIndexMod from "../../jobs/reconcile-search-index"
import * as recoverFulfilmentMod from "../../jobs/recover-fulfilment"
import * as refreshProductBadgesMod from "../../jobs/refresh-product-badges"
import * as retryPostOrderTasksMod from "../../jobs/retry-post-order-tasks"
import * as sendCartRemindersMod from "../../jobs/send-cart-reminders"
import * as sendNewsletterWelcomeMod from "../../jobs/send-newsletter-welcome"
import * as syncFulfilmentStatusMod from "../../jobs/sync-fulfilment-status"
import { POD_MODULE } from "../../modules/pod"
import { validateContactAddressInput } from "../checkout-helpers"
import * as postOrderModule from "../post-order-tasks"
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
      return { statusCode, headers, body: jsonBody }
    },
  }
}

function uid(prefix: string): string {
  return `${prefix}_01T17${randomBytes(8).toString("hex").toUpperCase()}`
}

function hashSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex")
}

let pool: PgPoolLike
let pg: KnexQueryLike

beforeAll(async () => {
  process.env.COOKIE_SECRET =
    process.env.COOKIE_SECRET || "t17-test-cookie-secret-0123456789abcdef0123456789"
  const req = createRequire(path.join(process.cwd(), "package.json"))
  const pgMod = req("pg") as { Pool: new (opts: { connectionString: string }) => PgPoolLike }
  pool = new pgMod.Pool({ connectionString: DATABASE_URL })
  pg = createPgKnexAdapter(pool)
  const check = await pg.raw(`select 1 as ok`)
  expect(check.rows?.[0]?.ok).toBe(1)
})

afterAll(async () => {
  if (pool) {
    await pool.end()
  }
})

describe("T17 Item 1 (N23a): findExistingOrderIdForCart never swallows DB errors", () => {
  it("returns order_id when linked, null when absent, and throws when either query fails", async () => {
    const cartId = uid("cart")
    const orderId = uid("order")
    const emptyCartId = uid("cart")

    await pg.raw(
      `insert into "cart" ("id", "currency_code", "email", "metadata", "created_at", "updated_at")
       values (?, 'usd', 't17-n23a@example.com', '{}'::jsonb, now(), now()),
              (?, 'usd', 't17-n23a-empty@example.com', '{}'::jsonb, now(), now())`,
      [cartId, emptyCartId]
    )
    await pg.raw(
      `insert into "order" ("id", "customer_id", "email", "currency_code", "status", "is_draft_order", "created_at", "updated_at")
       values (?, null, 't17-n23a@example.com', 'usd', 'pending', false, now(), now())`,
      [orderId]
    )
    await pg.raw(
      `insert into "order_cart" ("id", "order_id", "cart_id", "created_at", "updated_at")
       values (?, ?, ?, now(), now())`,
      [uid("oc"), orderId, cartId]
    )

    const okScope = {
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.PG_CONNECTION) return pg
        throw new Error(`Not registered: ${key}`)
      },
    }

    const failOrderCartScope = {
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.PG_CONNECTION) {
          return {
            async raw(sql: string, bindings: unknown[] = []) {
              if (/from\s+"order_cart"/i.test(sql)) {
                throw new Error("simulated postgres connection reset on order_cart")
              }
              return pg.raw(sql, bindings)
            },
          } satisfies KnexQueryLike
        }
        throw new Error(`Not registered: ${key}`)
      },
    }

    const failTaskTableScope = {
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.PG_CONNECTION) {
          return {
            async raw(sql: string, bindings: unknown[] = []) {
              if (/from\s+"post_order_task"/i.test(sql)) {
                throw new Error("simulated postgres timeout on post_order_task")
              }
              return pg.raw(sql, bindings)
            },
          } satisfies KnexQueryLike
        }
        throw new Error(`Not registered: ${key}`)
      },
    }

    try {
      expect(await postOrderModule.findExistingOrderIdForCart(okScope, cartId)).toBe(orderId)
      expect(await postOrderModule.findExistingOrderIdForCart(okScope, emptyCartId)).toBeNull()

      await expect(
        postOrderModule.findExistingOrderIdForCart(failOrderCartScope, cartId)
      ).rejects.toThrow(/order_cart|connection reset/i)

      await expect(
        postOrderModule.findExistingOrderIdForCart(failTaskTableScope, emptyCartId)
      ).rejects.toThrow(/post_order_task|timeout/i)

      // Caller refusal: checkout/complete must return 403 with no order data and no access token
      const res = createMockRes()
      const req = {
        body: { cart_id: cartId, provider_id: "pp_manual-test_dev" },
        headers: {},
        scope: failOrderCartScope,
      } as unknown as MedusaRequest
      await checkoutCompletePost(req, res as unknown as MedusaResponse)
      const state = res.getState()
      expect(state.statusCode).toBe(403)
      expect(state.body?.order).toBeUndefined()
      expect(state.body?.order_id).toBeUndefined()
      expect(state.body?.access_token).toBeUndefined()
      expect(typeof state.body?.error).toBe("string")
    } finally {
      await pg.raw(`delete from "order_cart" where "cart_id" = ?`, [cartId])
      await pg.raw(`delete from "order" where "id" = ?`, [orderId])
      await pg.raw(`delete from "cart" where "id" = any(?)`, [[cartId, emptyCartId]])
    }
  })
})

describe("T17 Item 2 (N23b): cart metadata protection & legacy guest cart refusal", () => {
  it("middleware rejects underscore-prefixed cart metadata keys and null metadata on /store/carts* regardless of env or BFF auth", () => {
    const mw = (middlewaresModule as Record<string, unknown>).rejectUnderscoreCartMetadata as
      | ((req: MedusaRequest, res: MedusaResponse, next: () => void) => void)
      | undefined
    expect(typeof mw).toBe("function")
    if (!mw) return

    const testCases: Array<{ label: string; body: Record<string, unknown> }> = [
      { label: "set _checkout_secret_hash", body: { metadata: { _checkout_secret_hash: "evil" } } },
      { label: "delete _checkout_secret_hash via empty string", body: { metadata: { _checkout_secret_hash: "" } } },
      { label: "set another underscore key", body: { metadata: { _server_flag: true } } },
      { label: "wipe metadata with null", body: { metadata: null } },
    ]

    for (const tc of testCases) {
      let nextCalled = false
      const res = createMockRes()
      const req = {
        path: "/store/carts/cart_01TEST",
        body: tc.body,
        headers: {},
      } as unknown as MedusaRequest
      mw(req, res as unknown as MedusaResponse, () => {
        nextCalled = true
      })
      expect(nextCalled, tc.label).toBe(false)
      expect(res.getState().statusCode, tc.label).toBe(400)
    }

    // Normal non-underscore cart metadata passes
    let allowedNext = false
    const okRes = createMockRes()
    mw(
      {
        path: "/store/carts/cart_01TEST",
        body: { metadata: { preferred_shipping_code: "standard" } },
        headers: {},
      } as unknown as MedusaRequest,
      okRes as unknown as MedusaResponse,
      () => {
        allowedNext = true
      }
    )
    expect(allowedNext).toBe(true)

    // Verify /store/carts* route config wires both enforceBffAuthForStorePod and rejectUnderscoreCartMetadata
    const routes = (
      middlewaresModule.default as unknown as {
        routes?: Array<{ matcher?: string; middlewares?: unknown[] }>
      }
    ).routes
    const cartRoute = (routes || []).find((r) => r.matcher === "/store/carts*")
    expect(cartRoute).toBeDefined()
    expect(cartRoute?.middlewares).toContain(middlewaresModule.enforceBffAuthForStorePod)
    expect(cartRoute?.middlewares).toContain(mw)

    // Verify production BFF auth refuses POST /store/carts/:id without X-BFF-Auth
    const prevEnv = process.env.NODE_ENV
    try {
      process.env.NODE_ENV = "production"
      let bffNext = false
      const bffRes = createMockRes()
      middlewaresModule.enforceBffAuthForStorePod(
        {
          path: "/store/carts/cart_01TEST",
          headers: {},
          socket: { remoteAddress: "127.0.0.1" },
        } as unknown as MedusaRequest,
        bffRes as unknown as MedusaResponse,
        () => {
          bffNext = true
        }
      )
      expect(bffNext).toBe(false)
      expect(bffRes.getState().statusCode).toBe(403)
    } finally {
      process.env.NODE_ENV = prevEnv
    }

    // Verify cart-mutation payload parsers never accept cart-level _checkout_secret_hash metadata
    const addParsed = parseBatchAddBody({
      items: [{ variant_id: "variant_01TEST0001", quantity: 1 }],
      metadata: { _checkout_secret_hash: "attacker" },
      preferred_shipping_code: "standard",
    })
    expect(addParsed.ok).toBe(true)
    if (addParsed.ok) {
      expect("metadata" in addParsed).toBe(false)
    }

    const editParsed = parseUpdateLineBody({
      quantity: 2,
      cart_metadata: { _checkout_secret_hash: "attacker" },
    })
    expect(editParsed.ok).toBe(true)
    if (editParsed.ok) {
      expect("cart_metadata" in editParsed).toBe(false)
    }

    const contactParsed = validateContactAddressInput({
      email: "buyer@example.com",
      shipping_address: {
        first_name: "Jane",
        last_name: "Doe",
        address_1: "100 Main St",
        city: "Austin",
        province: "TX",
        postal_code: "78701",
        country_code: "US",
      },
      metadata: { _checkout_secret_hash: "" },
    })
    expect(contactParsed.valid).toBe(true)
    expect("metadata" in (contactParsed.normalized || {})).toBe(false)
  })

  it("refuses guest completion of a legacy cart with no _checkout_secret_hash and asks to refresh the cart", async () => {
    const legacyCartId = uid("cart")
    await pg.raw(
      `insert into "cart" ("id", "currency_code", "email", "metadata", "created_at", "updated_at")
       values (?, 'usd', 'legacy-guest@example.com', '{}'::jsonb, now(), now())`,
      [legacyCartId]
    )

    const scope = {
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.PG_CONNECTION) return pg
        throw new Error(`Not registered: ${key}`)
      },
    }

    try {
      const res = createMockRes()
      const req = {
        body: { cart_id: legacyCartId, provider_id: "pp_manual-test_dev" },
        headers: {},
        scope,
      } as unknown as MedusaRequest
      await checkoutCompletePost(req, res as unknown as MedusaResponse)
      const state = res.getState()
      expect(state.statusCode).toBe(409)
      expect(state.body?.code).toBe("CART_REFRESH_REQUIRED")
      expect(String(state.body?.error || "")).toMatch(/refresh/i)
      expect(state.body?.order).toBeUndefined()
      expect(state.body?.order_id).toBeUndefined()
      expect(state.body?.access_token).toBeUndefined()
    } finally {
      await pg.raw(`delete from "cart" where "id" = ?`, [legacyCartId])
    }
  })
})

describe("T17 Item 3 (N24): reconciliation job registration via Medusa JobLoader", () => {
  it("loads apps/backend/src/jobs via Medusa JobLoader and registers reconcile-post-order-tasks with schedule */5 * * * *", async () => {
    const srcJobsDir = path.resolve(__dirname, "../../jobs")
    const scheduled = new Map<string, { cron?: string }>()
    const prevStorage = (WorkflowScheduler as unknown as { storage?: unknown }).storage
    WorkflowScheduler.setStorage({
      async schedule(id: string, cfg: { cron?: string }) {
        scheduled.set(id, cfg)
      },
      async remove(id: string) {
        scheduled.delete(id)
      },
      async removeAll() {
        scheduled.clear()
      },
    } as never)

    const mockContainer = {
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.LOGGER) {
          return {
            debug: () => {},
            info: () => {},
            warn: () => {},
            error: () => {},
          }
        }
        throw new Error(`Not registered: ${key}`)
      },
    }

    try {
      const { readDirRecursive } = await import("@medusajs/framework/utils")
      const entries = await readDirRecursive(srcJobsDir)
      const jobFiles = entries
        .filter((entry) => {
          const parsed = path.parse(entry.name)
          const dir = entry.parentPath || srcJobsDir
          return (
            !entry.isDirectory() &&
            parsed.name !== "index" &&
            !parsed.base.endsWith(".d.ts") &&
            !dir.includes("__tests__") &&
            [".js", ".ts"].includes(parsed.ext) &&
            !/^_[^/\\]*(\.[^/\\]+)?$/.test(parsed.base) &&
            !/\.spec\.[jt]s$/.test(parsed.base) &&
            !/\.test\.[jt]s$/.test(parsed.base)
          )
        })
        .map((entry) => path.join(entry.parentPath || srcJobsDir, entry.name))

      const jobModulesByBasename: Record<string, unknown> = {
        "cleanup-abandoned-uploads.ts": cleanupAbandonedUploadsMod,
        "cleanup-delivered-order-uploads.ts": cleanupDeliveredOrderUploadsMod,
        "process-email-outbox.ts": processEmailOutboxMod,
        "reconcile-orphan-uploads.ts": reconcileOrphanUploadsMod,
        "reconcile-post-order-tasks.ts": reconcilePostOrderTasksMod,
        "reconcile-search-index.ts": reconcileSearchIndexMod,
        "capture-authorized-payments.ts": captureAuthorizedPaymentsMod,
        "send-cart-reminders.ts": sendCartRemindersMod,
        "send-newsletter-welcome.ts": sendNewsletterWelcomeMod,
        "recover-fulfilment.ts": recoverFulfilmentMod,
        "refresh-product-badges.ts": refreshProductBadgesMod,
        "retry-post-order-tasks.ts": retryPostOrderTasksMod,
        "sync-fulfilment-status.ts": syncFulfilmentStatusMod,
      }

      class InspectableJobLoader extends JobLoader {
        async registerModule(filePath: string, mod: unknown) {
          await this.onFileLoaded(filePath, mod as Parameters<JobLoader["onFileLoaded"]>[1])
        }
      }

      const loader = new InspectableJobLoader([srcJobsDir], mockContainer as never)
      for (const fullPath of jobFiles) {
        const mod = jobModulesByBasename[path.basename(fullPath)]
        expect(mod, `job module ${fullPath} should be registered`).toBeDefined()
        await loader.registerModule(fullPath, mod)
      }

      const wf = WorkflowManager.getWorkflow("job-reconcile-post-order-tasks")
      expect(wf).toBeDefined()
      const schedule = wf?.options?.schedule as { cron?: string } | undefined
      expect(schedule?.cron).toBe("*/5 * * * *")
      expect(scheduled.get("job-reconcile-post-order-tasks")?.cron).toBe("*/5 * * * *")
    } finally {
      WorkflowScheduler.setStorage(prevStorage as never)
    }
  })

  it("restores deleted post_order_task rows for an order in one tick when the reconciliation job handler runs", async () => {
    const orderId = uid("order")
    const cartId = uid("cart")
    const scope = {
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.PG_CONNECTION) return pg
        if (key === ContainerRegistrationKeys.LOGGER) {
          return { info: () => {}, warn: () => {}, error: () => {} }
        }
        if (key === POD_MODULE) {
          return {
            async listPodUploads() {
              return []
            },
            async listPodOrderEmails() {
              return [{ id: "already_sent_t17" }]
            },
          }
        }
        if (key === ContainerRegistrationKeys.QUERY) {
          return {
            async graph() {
              return {
                data: [
                  {
                    id: orderId,
                    display_id: 9717,
                    email: "t17-reconcile@example.com",
                    currency_code: "usd",
                    created_at: new Date(),
                    subtotal: 20,
                    total: 25,
                    shipping_total: 5,
                    tax_total: 0,
                    discount_total: 0,
                    items: [],
                  },
                ],
              }
            },
          }
        }
        throw new Error(`Not registered: ${key}`)
      },
    }

    await pg.raw(
      `insert into "cart" ("id", "currency_code", "email", "metadata", "created_at", "updated_at")
       values (?, 'usd', 't17-reconcile@example.com', '{}'::jsonb, now(), now())`,
      [cartId]
    )
    await pg.raw(
      `insert into "order" ("id", "customer_id", "email", "currency_code", "status", "is_draft_order", "created_at", "updated_at")
       values (?, null, 't17-reconcile@example.com', 'usd', 'pending', false, now(), now())`,
      [orderId]
    )
    await pg.raw(
      `insert into "order_cart" ("id", "order_id", "cart_id", "created_at", "updated_at")
       values (?, ?, ?, now(), now())`,
      [uid("oc"), orderId, cartId]
    )

    try {
      // Seed and then delete the order's task rows
      for (const task of postOrderModule.POST_ORDER_TASK_NAMES) {
        await postOrderModule.ensurePostOrderTask(scope, { orderId, cartId, task })
      }
      await pg.raw(`delete from "post_order_task" where "order_id" = ?`, [orderId])
      const before = await pg.raw(
        `select "id" from "post_order_task" where "order_id" = ? and "deleted_at" is null`,
        [orderId]
      )
      expect(before.rows?.length || 0).toBe(0)

      // Invoke the reconciliation job handler through the container (one schedule tick)
      await reconcilePostOrderTasksMod.default(scope as never)

      const after = await pg.raw(
        `select "task", "status" from "post_order_task" where "order_id" = ? and "deleted_at" is null order by "task" asc`,
        [orderId]
      )
      expect(after.rows?.length).toBe(postOrderModule.POST_ORDER_TASK_NAMES.length)
      expect((after.rows || []).map((r) => String(r.task)).sort()).toEqual(
        [...postOrderModule.POST_ORDER_TASK_NAMES].sort()
      )
    } finally {
      await pg.raw(`delete from "post_order_task" where "order_id" = ?`, [orderId])
      await pg.raw(`delete from "order_cart" where "cart_id" = ?`, [cartId])
      await pg.raw(`delete from "order" where "id" = ?`, [orderId])
      await pg.raw(`delete from "cart" where "id" = ?`, [cartId])
    }
  })
})

describe("T17 Item 4 (N25): atomic attempt increment on claim, heartbeat + timeout abort, fresh DB now()", () => {
  it("increments attempts atomically in claimPostOrderTask so repeated crashes still hit MAX_POST_ORDER_ATTEMPTS", async () => {
    const orderId = uid("order")
    const scope = {
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.PG_CONNECTION) return pg
        throw new Error(`Not registered: ${key}`)
      },
    }

    try {
      const task = await postOrderModule.ensurePostOrderTask(scope, {
        orderId,
        cartId: null,
        task: "bind_uploads",
      })
      expect(task.attempts).toBe(0)

      // Simulate 10 worker crashes after claiming (never calling finishClaimedPostOrderTask)
      let currentTime = new Date("2026-12-04T00:00:00.000Z")
      for (let i = 1; i <= postOrderModule.MAX_POST_ORDER_ATTEMPTS; i += 1) {
        const claim = await postOrderModule.claimPostOrderTask(scope, task.id, { now: currentTime })
        expect(claim.claimed, `claim #${i} should succeed`).toBe(true)
        if (claim.claimed) {
          expect(claim.row.attempts).toBe(i)
        }
        const dbRow = await pg.raw(`select "status", "attempts" from "post_order_task" where "id" = ?`, [
          task.id,
        ])
        expect(dbRow.rows?.[0]?.status).toBe("running")
        expect(Number(dbRow.rows?.[0]?.attempts)).toBe(i)
        // Advance past 5-minute lease
        currentTime = new Date(currentTime.getTime() + postOrderModule.POST_ORDER_TASK_LEASE_MS + 60_000)
      }

      // 11th claim must fail even after lease expiry because attempts reached MAX_POST_ORDER_ATTEMPTS
      const eleventh = await postOrderModule.claimPostOrderTask(scope, task.id, { now: currentTime })
      expect(eleventh.claimed).toBe(false)
      if (!eleventh.claimed) {
        expect(eleventh.attempts).toBe(postOrderModule.MAX_POST_ORDER_ATTEMPTS)
      }
    } finally {
      await pg.raw(`delete from "post_order_task" where "order_id" = ?`, [orderId])
    }
  })

  it("renews lease on heartbeat and aborts a handler running longer than timeout so two runners never overlap", async () => {
    const mod = postOrderModule as unknown as Record<string, unknown>
    expect(mod.POST_ORDER_TASK_LEASE_MS).toBe(5 * 60 * 1000)
    expect(mod.POST_ORDER_TASK_HEARTBEAT_MS).toBe(60 * 1000)
    expect(mod.POST_ORDER_TASK_TIMEOUT_MS).toBe(4 * 60 * 1000)

    const orderId = uid("order")
    const scope = {
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.PG_CONNECTION) return pg
        throw new Error(`Not registered: ${key}`)
      },
    }

    try {
      // Part A: Heartbeat renews claimed_at in Postgres while task is running
      const hbTask = await postOrderModule.ensurePostOrderTask(scope, {
        orderId,
        cartId: null,
        task: "bind_uploads",
      })

      let claimedAtBeforeHb = 0
      let claimedAtAfterHb = 0
      const hbRes = await postOrderModule.runSinglePostOrderTask(scope, hbTask, {
        heartbeatMs: 40,
        timeoutMs: 2000,
        leaseMs: 500,
        executors: {
          bindUploads: async () => {
            const first = await pg.raw(
              `select extract(epoch from "claimed_at") * 1000 as claimed_ms from "post_order_task" where "id" = ?`,
              [hbTask.id]
            )
            claimedAtBeforeHb = Number(first.rows?.[0]?.claimed_ms || 0)
            await new Promise((r) => setTimeout(r, 130))
            const second = await pg.raw(
              `select extract(epoch from "claimed_at") * 1000 as claimed_ms from "post_order_task" where "id" = ?`,
              [hbTask.id]
            )
            claimedAtAfterHb = Number(second.rows?.[0]?.claimed_ms || 0)
          },
        },
      } as never)

      expect(hbRes.ok).toBe(true)
      expect(hbRes.status).toBe("done")
      expect(claimedAtAfterHb).toBeGreaterThan(claimedAtBeforeHb)

      // Part B: Handler exceeding timeoutMs is aborted before lease expires
      const toTask = await postOrderModule.ensurePostOrderTask(scope, {
        orderId,
        cartId: null,
        task: "send_confirmation_email",
      })

      // N28: the handler below ignores the abort signal, like the production handlers.
      // After the timeout the caller gets an answer, but the claim is kept (status stays
      // "running", lease renewed) until the handler really settles, so no second runner
      // can start the same side effect.
      let sawAbort = false
      let handlerFinished = false
      let secondRunnerExecuted = false
      const startMs = Date.now()
      const toRes = await postOrderModule.runSinglePostOrderTask(scope, toTask, {
        heartbeatMs: 40,
        timeoutMs: 120,
        leaseMs: 300,
        executors: {
          sendConfirmationEmail: async (_oid: string, signal?: AbortSignal) => {
            signal?.addEventListener("abort", () => {
              sawAbort = true
            })
            await new Promise<void>((resolve) => setTimeout(resolve, 900))
            handlerFinished = true
          },
        } as never,
      } as never)
      const elapsed = Date.now() - startMs

      expect(toRes.ok).toBe(false)
      expect(toRes.status).toBe("running")
      expect(sawAbort).toBe(true)
      expect(elapsed).toBeLessThan(800)
      expect(toRes.error).toMatch(/timed out|aborted/i)
      expect(handlerFinished).toBe(false)

      // Longer than the lease (300ms): without the kept heartbeat the task would be claimable.
      await new Promise<void>((resolve) => setTimeout(resolve, 450))
      expect(handlerFinished).toBe(false)
      const midRow = await pg.raw(`select "status" from "post_order_task" where "id" = ?`, [toTask.id])
      expect(midRow.rows?.[0]?.status).toBe("running")
      const second = await postOrderModule.runSinglePostOrderTask(scope, toTask, {
        heartbeatMs: 40,
        timeoutMs: 120,
        leaseMs: 300,
        executors: {
          sendConfirmationEmail: async () => {
            secondRunnerExecuted = true
          },
        } as never,
      } as never)
      expect(secondRunnerExecuted).toBe(false)
      expect(second.ok).toBe(false)

      // Once the first handler settles the task goes back to pending, never "done".
      await new Promise<void>((resolve) => setTimeout(resolve, 700))
      expect(handlerFinished).toBe(true)
      const endRow = await pg.raw(`select "status", "claim_token" from "post_order_task" where "id" = ?`, [toTask.id])
      expect(endRow.rows?.[0]?.status).toBe("pending")
    } finally {
      await pg.raw(`delete from "post_order_task" where "order_id" = ?`, [orderId])
    }
  })

  it("uses a fresh database now() per claim across a batch in retryPendingPostOrderTasks", async () => {
    const orderId = uid("order")
    const scope = {
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.PG_CONNECTION) return pg
        throw new Error(`Not registered: ${key}`)
      },
    }

    try {
      const task1 = await postOrderModule.ensurePostOrderTask(scope, {
        orderId,
        cartId: null,
        task: "bind_uploads",
      })
      const task2 = await postOrderModule.ensurePostOrderTask(scope, {
        orderId,
        cartId: null,
        task: "send_confirmation_email",
      })

      const observedClaimedAt: number[] = []
      // Capture claimed_at during execution of each task in the same batch
      const summary = await postOrderModule.retryPendingPostOrderTasks(scope, {
        executors: {
          bindUploads: async () => {
            const r = await pg.raw(
              `select extract(epoch from "claimed_at") * 1000 as claimed_ms from "post_order_task" where "id" = ?`,
              [task1.id]
            )
            observedClaimedAt.push(Number(r.rows?.[0]?.claimed_ms || 0))
            await new Promise((res) => setTimeout(res, 120))
          },
          sendConfirmationEmail: async () => {
            const r = await pg.raw(
              `select extract(epoch from "claimed_at") * 1000 as claimed_ms from "post_order_task" where "id" = ?`,
              [task2.id]
            )
            observedClaimedAt.push(Number(r.rows?.[0]?.claimed_ms || 0))
          },
        },
      })

      expect(summary.completed).toBeGreaterThanOrEqual(2)
      expect(observedClaimedAt.length).toBe(2)
      // Must NOT share the same batch-start timestamp: task2 claimed_at must be strictly later
      expect(observedClaimedAt[1]).toBeGreaterThan(observedClaimedAt[0] + 50)
    } finally {
      await pg.raw(`delete from "post_order_task" where "order_id" = ?`, [orderId])
    }
  })
})

describe("T17 Item 5: runSinglePostOrderTask reports actual persisted state on finish failure", () => {
  it("re-reads the row and never assumes done when finishClaimedPostOrderTask returns false or throws", async () => {
    const orderId = uid("order")
    const baseScope = {
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.PG_CONNECTION) return pg
        throw new Error(`Not registered: ${key}`)
      },
    }

    try {
      // Case A: conditional finish returns false because another worker superseded claim_token
      const taskA = await postOrderModule.ensurePostOrderTask(baseScope, {
        orderId,
        cartId: null,
        task: "bind_uploads",
      })
      const resA = await postOrderModule.runSinglePostOrderTask(baseScope, taskA, {
        executors: {
          bindUploads: async () => {
            // Simulate another runner superseding the claim while handler was executing
            await pg.raw(
              `update "post_order_task"
               set "status" = 'pending', "claim_token" = null, "claimed_at" = null
               where "id" = ?`,
              [taskA.id]
            )
          },
        },
      })
      expect(resA.ok).toBe(false)
      expect(resA.status).toBe("pending")

      // Case B: finishClaimedPostOrderTask throws a DB error -> re-reads actual row ("running"), never returns "done"
      const taskB = await postOrderModule.ensurePostOrderTask(baseScope, {
        orderId,
        cartId: null,
        task: "send_confirmation_email",
      })
      const failFinishScope = {
        resolve(key: string) {
          if (key === ContainerRegistrationKeys.PG_CONNECTION) {
            return {
              async raw(sql: string, bindings: unknown[] = []) {
                if (/update\s+"post_order_task"[\s\S]*"claim_token"\s*=\s*null/i.test(sql)) {
                  throw new Error("simulated DB write failure during finish")
                }
                return pg.raw(sql, bindings)
              },
            } satisfies KnexQueryLike
          }
          throw new Error(`Not registered: ${key}`)
        },
      }

      const resB = await postOrderModule.runSinglePostOrderTask(failFinishScope, taskB, {
        executors: {
          sendConfirmationEmail: async () => {
            // Handler itself succeeds
          },
        },
      })
      expect(resB.ok).toBe(false)
      expect(resB.status).toBe("running")
    } finally {
      await pg.raw(`delete from "post_order_task" where "order_id" = ?`, [orderId])
    }
  })
})


describe("N29: a task left running after its final attempt is marked failed", () => {
  it("marks an exhausted running task with an expired lease as failed", async () => {
    const orderId = uid("order")
    const scope = {
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.PG_CONNECTION) return pg
        throw new Error(`Not registered: ${key}`)
      },
    }
    try {
      const task = await postOrderModule.ensurePostOrderTask(scope, {
        orderId,
        cartId: null,
        task: "send_confirmation_email",
      })
      await pg.raw(
        `update "post_order_task" set "status" = 'running', "attempts" = ?, "claimed_at" = now() - interval '1 hour', "claim_token" = 'dead-worker' where "id" = ?`,
        [postOrderModule.MAX_POST_ORDER_ATTEMPTS, task.id]
      )
      let executed = false
      await postOrderModule.retryPendingPostOrderTasks(scope, {
        executors: {
          sendConfirmationEmail: async () => {
            executed = true
          },
        } as never,
      } as never)
      const row = await pg.raw(`select "status", "claim_token" from "post_order_task" where "id" = ?`, [task.id])
      expect(row.rows?.[0]?.status).toBe("failed")
      expect(row.rows?.[0]?.claim_token).toBeNull()
      expect(executed).toBe(false)
    } finally {
      await pg.raw(`delete from "post_order_task" where "order_id" = ?`, [orderId])
    }
  })
})


describe("A handler that never settles does not hold its claim for ever", () => {
  it("stops renewing after maxHoldMs so a later attempt can claim the task", async () => {
    const orderId = uid("order")
    const scope = {
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.PG_CONNECTION) return pg
        throw new Error(`Not registered: ${key}`)
      },
    }
    try {
      const task = await postOrderModule.ensurePostOrderTask(scope, {
        orderId,
        cartId: null,
        task: "send_confirmation_email",
      })
      const first = await postOrderModule.runSinglePostOrderTask(scope, task, {
        heartbeatMs: 40,
        timeoutMs: 100,
        leaseMs: 250,
        maxHoldMs: 400,
        executors: {
          // never settles and ignores the abort signal
          sendConfirmationEmail: () => new Promise<void>(() => {}),
        } as never,
      } as never)
      expect(first.status).toBe("running")

      // Inside the hold window the claim is still protected.
      await new Promise<void>((resolve) => setTimeout(resolve, 200))
      let ranEarly = false
      await postOrderModule.runSinglePostOrderTask(scope, task, {
        leaseMs: 250,
        executors: {
          sendConfirmationEmail: async () => {
            ranEarly = true
          },
        } as never,
      } as never)
      expect(ranEarly).toBe(false)

      // After maxHoldMs plus one lease the task is claimable again and finishes.
      await new Promise<void>((resolve) => setTimeout(resolve, 700))
      let ranLater = false
      const later = await postOrderModule.runSinglePostOrderTask(scope, task, {
        leaseMs: 250,
        executors: {
          sendConfirmationEmail: async () => {
            ranLater = true
          },
        } as never,
      } as never)
      expect(ranLater).toBe(true)
      expect(later.status).toBe("done")
      const row = await pg.raw(`select "status", "attempts" from "post_order_task" where "id" = ?`, [task.id])
      expect(row.rows?.[0]?.status).toBe("done")
      expect(Number(row.rows?.[0]?.attempts)).toBe(2)
    } finally {
      await pg.raw(`delete from "post_order_task" where "order_id" = ?`, [orderId])
    }
  })
})
