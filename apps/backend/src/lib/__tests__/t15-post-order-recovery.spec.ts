import { describe, expect, it, vi } from "vitest"
import type { MedusaContainer } from "@medusajs/framework/types"
import type { OrderConfirmationData } from "@pod-store/personalizer"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { POD_MODULE } from "../../modules/pod"
import {
  finalizeCompletedOrder,
  findExistingOrderIdForCart,
  retryPendingPostOrderTasks,
  type PostOrderTaskRow,
} from "../post-order-tasks"
import { verifyOrderAccessToken } from "../order-confirmation-builder"

interface InMemoryTask extends PostOrderTaskRow {
  created_at: Date
}

function makeFakeContainer(opts?: { linkedCartOrders?: Map<string, string> }) {
  const tasks: InMemoryTask[] = []
  const linkedCartOrders = opts?.linkedCartOrders ?? new Map<string, string>()

  const podService = {
    async listPostOrderTasks(filter: Record<string, unknown>, config?: { skip?: number; take?: number }) {
      let out = tasks.filter((row) => {
        for (const [k, v] of Object.entries(filter)) {
          if ((row as unknown as Record<string, unknown>)[k] !== v) return false
        }
        return true
      })
      const skip = config?.skip ?? 0
      const take = config?.take ?? out.length
      out = out.slice(skip, skip + take)
      return out.map((r) => ({ ...r }))
    },
    async createPostOrderTasks(input: Record<string, unknown>) {
      const existing = tasks.find(
        (t) => t.order_id === input.order_id && t.task === input.task
      )
      if (existing) {
        const err = new Error("duplicate key value violates unique constraint") as Error & { code?: string }
        err.code = "23505"
        throw err
      }
      const created: InMemoryTask = {
        id: `potask_${tasks.length + 1}`,
        order_id: String(input.order_id),
        cart_id: input.cart_id != null ? String(input.cart_id) : null,
        task: String(input.task) as PostOrderTaskRow["task"],
        status: (String(input.status || "pending") as PostOrderTaskRow["status"]),
        attempts: Number(input.attempts || 0),
        payload: (input.payload ?? null) as PostOrderTaskRow["payload"],
        last_error: input.last_error != null ? String(input.last_error) : null,
        completed_at: (input.completed_at as Date | null) ?? null,
        created_at: new Date(),
      }
      tasks.push(created)
      return { ...created }
    },
    async updatePostOrderTasks(patch: Record<string, unknown>) {
      const row = tasks.find((t) => t.id === patch.id)
      if (!row) throw new Error(`Task not found: ${String(patch.id)}`)
      if (patch.status !== undefined) row.status = patch.status as PostOrderTaskRow["status"]
      if (patch.attempts !== undefined) row.attempts = Number(patch.attempts)
      if (patch.last_error !== undefined) {
        row.last_error = patch.last_error == null ? null : String(patch.last_error)
      }
      if (patch.completed_at !== undefined) {
        row.completed_at = (patch.completed_at as Date | null) ?? null
      }
      if (patch.claimed_at !== undefined) {
        row.claimed_at = (patch.claimed_at as Date | null) ?? null
      }
      if (patch.claim_token !== undefined) {
        row.claim_token = patch.claim_token == null ? null : String(patch.claim_token)
      }
      return { ...row }
    },
    async listPodUploads() {
      return []
    },
    async updatePodUploads() {
      return {}
    },
  }

  const queryGraph = {
    async graph(req: { entity: string; filters?: Record<string, unknown> }) {
      if (req.entity === "order_cart") {
        const cid = String(req.filters?.cart_id || "")
        const oid = linkedCartOrders.get(cid)
        return { data: oid ? [{ order_id: oid, cart_id: cid }] : [] }
      }
      return { data: [] }
    },
  }

  const container: Pick<MedusaContainer, "resolve"> = {
    resolve(key: string) {
      if (key === POD_MODULE) return podService
      if (key === ContainerRegistrationKeys.QUERY) return queryGraph
      throw new Error(`Not registered: ${key}`)
    },
  }

  return { container, tasks, podService, linkedCartOrders }
}

function makeConfirmation(orderId: string, email: string): OrderConfirmationData {
  return {
    order_id: orderId,
    order_number: "#1042",
    placed_at: new Date().toISOString(),
    email,
    store_name: "POD Store",
    store_url: "http://localhost:58000",
    currency: "USD",
    subtotal: 29.99,
    discount_total: 0,
    discount_codes: [],
    shipping_total: 5.99,
    tax_total: 2.5,
    tax_placeholder: true,
    total: 38.48,
    shipping_address: null,
    delivery: null,
    payment_method_label: "Test payment (manual-test)",
    returns_statement: null,
    items: [],
  }
}

describe("N17: post-order point-of-no-return recovery", () => {
  it("forces each post-order step to fail once, still returns order_id + valid confirmation token, and retries every task to done", async () => {
    process.env.COOKIE_SECRET = process.env.COOKIE_SECRET || "test-cookie-secret-t15-0123456789abcdef"

    const { container, tasks } = makeFakeContainer()
    const orderId = "order_01T15RECOVERYTEST000001"
    const cartId = "cart_01T15RECOVERYTEST000001"
    const email = "buyer-n17@example.com"

    let bindCalls = 0
    let emailCalls = 0
    let loadCalls = 0

    const failOnceExecutors = {
      bindUploads: vi.fn(async () => {
        bindCalls += 1
        if (bindCalls === 1) throw new Error("transient DB lock during upload attach")
      }),
      sendConfirmationEmail: vi.fn(async () => {
        emailCalls += 1
        if (emailCalls === 1) throw new Error("transient SMTP connection reset")
      }),
      loadConfirmation: vi.fn(async (id: string) => {
        loadCalls += 1
        if (loadCalls === 1) throw new Error("transient read-replica lag loading order")
        return makeConfirmation(id, email)
      }),
    }

    // 1. Initial post-order finalization: every post-order step fails once, yet caller gets a valid order response
    const result = await finalizeCompletedOrder(container, {
      orderId,
      cartId,
      fallbackEmail: email,
      uploadIds: ["podupl_test_1"],
      executors: failOnceExecutors,
    })

    expect(result.type).toBe("order")
    expect(result.order_id).toBe(orderId)
    expect(result.order.order_id).toBe(orderId)
    expect(result.post_order_pending).toBe(true)
    expect(result.access_token).toBeTruthy()
    expect(verifyOrderAccessToken(orderId, email, result.access_token!)).toBe(true)

    // All three tasks recorded in post_order_task as pending with attempts=1
    expect(tasks).toHaveLength(3)
    for (const taskName of ["bind_uploads", "send_confirmation_email", "load_confirmation"]) {
      const row = tasks.find((t) => t.task === taskName)
      expect(row).toBeDefined()
      expect(row?.status).toBe("pending")
      expect(row?.attempts).toBe(1)
      expect(row?.last_error).toBeTruthy()
    }

    // 2. Background retry job runs and transitions every pending task to done
    const retrySummary = await retryPendingPostOrderTasks(container, {
      executors: failOnceExecutors,
    })

    expect(retrySummary).toEqual({
      processed: 3,
      completed: 3,
      pending: 0,
      failed: 0,
    })

    for (const row of tasks) {
      expect(row.status).toBe("done")
      expect(row.attempts).toBe(2)
      expect(row.last_error).toBeNull()
      expect(row.completed_at).toBeTruthy()
    }

    // 3. Running retry again is a no-op (idempotent)
    const secondRetry = await retryPendingPostOrderTasks(container, {
      executors: failOnceExecutors,
    })
    expect(secondRetry.processed).toBe(0)
    expect(bindCalls).toBe(2)
    expect(emailCalls).toBe(2)
    expect(loadCalls).toBe(2)
  })

  it("finds an already-created order for a cart and returns the exact same order on repeated completion without duplicating tasks", async () => {
    process.env.COOKIE_SECRET = process.env.COOKIE_SECRET || "test-cookie-secret-t15-0123456789abcdef"

    const cartId = "cart_01T15REPEATTEST000002"
    const orderId = "order_01T15REPEATTEST000002"
    const email = "repeat-buyer@example.com"
    const linked = new Map<string, string>([[cartId, orderId]])
    const { container, tasks } = makeFakeContainer({ linkedCartOrders: linked })

    const existing = await findExistingOrderIdForCart(container, cartId)
    expect(existing).toBe(orderId)

    const executors = {
      bindUploads: vi.fn(async () => {}),
      sendConfirmationEmail: vi.fn(async () => {}),
      loadConfirmation: vi.fn(async (id: string) => makeConfirmation(id, email)),
    }

    const first = await finalizeCompletedOrder(container, {
      orderId,
      cartId,
      fallbackEmail: email,
      executors,
    })
    const second = await finalizeCompletedOrder(container, {
      orderId,
      cartId,
      fallbackEmail: email,
      executors,
    })

    expect(first.order_id).toBe(orderId)
    expect(second.order_id).toBe(orderId)
    expect(second.post_order_pending).toBe(false)
    // bindUploads and sendConfirmationEmail were already done -> not re-executed
    expect(executors.bindUploads).toHaveBeenCalledTimes(1)
    expect(executors.sendConfirmationEmail).toHaveBeenCalledTimes(1)
    // Task table still has exactly 3 rows (one per task)
    expect(tasks).toHaveLength(3)
  })
})
