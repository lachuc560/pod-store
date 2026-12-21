import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { POD_MODULE } from "../../pod"
import { FULFIL_MODULE } from "../index"
import { cancelCommerceOrderWithMedusa, cancelFulfilmentOrder } from "../workflow"

const runMock = vi.fn()
const workflowFactory = vi.fn(() => ({ run: runMock }))

const refundMock = vi.fn()
const creditMock = vi.fn()

vi.mock("@medusajs/medusa/core-flows", () => ({
  cancelOrderWorkflow: (...args: unknown[]) => workflowFactory(...(args as [])),
  refundPaymentsWorkflow: () => ({ run: refundMock }),
  createOrderCreditLinesWorkflow: () => ({ run: creditMock }),
}))

const ORDER_ID = "order_01SELFCANCELFIXTURE1"

interface FakePayment {
  id: string
  canceled_at?: string | null
  captures?: Array<{ amount: number }>
  refunds?: Array<{ amount: number; status?: string; idempotency_key?: string | null }>
}

function createHarness(
  orderStatus = "pending",
  commerce: { payments?: FakePayment[]; fulfillments?: Array<{ canceled_at: string | null }>; sessions?: Array<{ status: string }> } = {}
) {
  const order = {
    id: ORDER_ID,
    status: orderStatus,
    canceled_at: null,
    currency_code: "usd",
    fulfillments: commerce.fulfillments ?? [],
    payment_collections: [{ payments: commerce.payments ?? [], payment_sessions: commerce.sessions ?? [] }],
  }
  const cancelPayment = vi.fn(async (id: string) => {
    const p = commerce.payments?.find((x) => x.id === id)
    if (p) p.canceled_at = new Date().toISOString()
  })
  const states: Array<Record<string, unknown>> = [
    { id: "fos_1", order_id: ORDER_ID, status: "scheduled", cancelled_at: null },
  ]
  // No supplier requests yet (order still inside the window), so only state and payment change.
  const requests: Array<Record<string, unknown>> = []
  const audit: Array<Record<string, unknown>> = []
  const fulfilService = {
    async listFulfilOrderStates(filter: { order_id?: string }) {
      return states.filter((s) => !filter.order_id || s.order_id === filter.order_id)
    },
    async listAllRequests(filter: { order_id?: string }) {
      return requests.filter((r) => !filter.order_id || r.order_id === filter.order_id)
    },
    async claimOrderForCancel() {
      states[0].status = "cancel_requested"
      return { claimed: true }
    },
    async updateFulfilOrderStates(patch: Record<string, unknown>) {
      const row = states.find((s) => s.id === patch.id)
      if (row) Object.assign(row, patch)
      return row
    },
    async createFulfilOrderStates(row: Record<string, unknown>) {
      states.push({ id: `fos_${states.length + 1}`, ...row })
    },
    async createFulfilAuditLogs(row: Record<string, unknown>) {
      audit.push(row)
    },
  }
  const container = {
    resolve(key: string) {
      if (key === FULFIL_MODULE) return fulfilService
      if (key === POD_MODULE) return { listAllPodSuppliers: async () => [] }
      if (key === ContainerRegistrationKeys.QUERY) {
        return {
          async graph() {
            return { data: [order] }
          },
        }
      }
      if (key === Modules.PAYMENT) return { cancelPayment }
      if (key === ContainerRegistrationKeys.LOGGER) return { warn: () => {} }
      throw new Error(`Unexpected resolve: ${key}`)
    },
  }
  return { container, states, requests, audit, order, cancelPayment }
}

beforeEach(() => {
  runMock.mockReset()
  workflowFactory.mockClear()
  refundMock.mockReset()
  creditMock.mockReset()
})

describe("shopper self-cancel cancels the commerce order (payment void/refund)", () => {
  it("runs Medusa cancelOrderWorkflow before marking the order canceled", async () => {
    const h = createHarness()
    runMock.mockResolvedValue({ result: undefined })
    const res = await cancelFulfilmentOrder(h.container, {
      orderId: ORDER_ID,
      actor: "customer",
      orderCreatedAt: new Date().toISOString(),
    })
    expect(res.ok).toBe(true)
    expect(workflowFactory).toHaveBeenCalledTimes(1)
    expect(runMock).toHaveBeenCalledWith({ input: { order_id: ORDER_ID, canceled_by: "customer" } })
    expect(h.states[0].status).toBe("cancelled")
  })

  it("does not cancel the order twice when Medusa already shows it canceled", async () => {
    const h = createHarness("canceled")
    await cancelCommerceOrderWithMedusa(h.container, ORDER_ID, "customer")
    expect(runMock).not.toHaveBeenCalled()
  })

  it("moves the order to needs-attention with a code when the payment cancel fails", async () => {
    const h = createHarness()
    const res = await cancelFulfilmentOrder(h.container, {
      orderId: ORDER_ID,
      actor: "customer",
      orderCreatedAt: new Date().toISOString(),
      cancelCommerceOrder: async () => {
        throw new Error("provider refused refund: pi_secret_detail")
      },
    })
    expect(res.ok).toBe(false)
    expect(res.code).toBe("payment_cancel_failed")
    expect(res.status).toBe("cancellation_needs_attention")
    expect(h.states[0].status).toBe("cancellation_needs_attention")
    expect(String(h.states[0].attention_reason)).toContain("pi_secret_detail")
  })

  it("admin cancellation keeps its old behaviour unless asked", async () => {
    const h = createHarness()
    const stub = vi.fn(async () => {})
    const res = await cancelFulfilmentOrder(h.container, {
      orderId: ORDER_ID,
      actor: "admin",
      cancelCommerceOrder: stub,
    })
    expect(res.ok).toBe(true)
    expect(stub).not.toHaveBeenCalled()
  })

  it("window closed returns a code so the route can show a fixed message", async () => {
    const h = createHarness()
    const res = await cancelFulfilmentOrder(h.container, {
      orderId: ORDER_ID,
      actor: "customer",
      orderCreatedAt: new Date(Date.now() - 48 * 3600_000).toISOString(),
    })
    expect(res.ok).toBe(false)
    expect(res.code).toBe("window_closed")
  })
})

describe("operator cancel and refund", () => {
  const paid = (): FakePayment[] => [{ id: "pay_1", captures: [{ amount: 25.5 }], refunds: [] }]
  const cancel = (h: ReturnType<typeof createHarness>, refund: boolean) =>
    cancelFulfilmentOrder(h.container as never, {
      orderId: ORDER_ID,
      actor: "admin",
      cancelCommerceOrderEnabled: refund,
    })

  it("refunds with a stable key before cancelling the order", async () => {
    const payments = paid()
    const h = createHarness("pending", { payments })
    refundMock.mockImplementation(async () => {
      expect(runMock).not.toHaveBeenCalled()
      payments[0].refunds = [{ amount: 25.5 }]
    })
    const res = await cancel(h, true)
    expect(res.ok).toBe(true)
    expect(refundMock.mock.calls[0][0].input[0]).toMatchObject({
      payment_id: "pay_1",
      amount: 25.5,
      idempotency_key: "order-cancel:pay_1:25.5",
    })
    expect(runMock).toHaveBeenCalledTimes(1)
  })

  it("reports a refund Medusa swallowed, does not cancel the order, and retries with the same key", async () => {
    const payments = paid()
    const h = createHarness("pending", { payments })
    refundMock.mockResolvedValueOnce({ result: [] }) // provider error: logged by Medusa, not thrown
    const res = await cancel(h, true)
    expect(res).toMatchObject({ ok: false, code: "payment_cancel_failed" })
    expect(res.error).toContain("did not refund 25.50 USD")
    expect(runMock).not.toHaveBeenCalled()
    expect(h.states[0].status).toBe("cancellation_needs_attention")

    refundMock.mockImplementationOnce(async () => {
      payments[0].refunds = [{ amount: 25.5 }]
    })
    expect((await cancel(h, true)).ok).toBe(true)
    const keys = refundMock.mock.calls.map((c) => c[0].input[0].idempotency_key)
    expect(new Set(keys).size).toBe(1)
    expect(h.states[0].status).toBe("cancelled")
  })

  it("refunds an order that is already canceled in Medusa but still owes money", async () => {
    const payments = paid()
    const h = createHarness("canceled", { payments })
    refundMock.mockImplementation(async () => {
      payments[0].refunds = [{ amount: 25.5 }]
    })
    expect((await cancel(h, true)).ok).toBe(true)
    expect(refundMock).toHaveBeenCalledTimes(1)
    expect(runMock).not.toHaveBeenCalled()
  })

  it("refunds later when production was canceled first and the payment kept", async () => {
    const payments = paid()
    const h = createHarness("pending", { payments })
    expect((await cancel(h, false)).ok).toBe(true)
    expect(refundMock).not.toHaveBeenCalled()

    // The shopper cannot undo the operator's decision, and is not told a refund happened.
    const shopper = await cancelFulfilmentOrder(h.container as never, { orderId: ORDER_ID, actor: "customer" })
    expect(shopper.ok).toBe(false)
    expect(refundMock).not.toHaveBeenCalled()

    refundMock.mockImplementation(async () => {
      payments[0].refunds = [{ amount: 25.5 }]
    })
    expect((await cancel(h, true)).ok).toBe(true)
    expect(refundMock).toHaveBeenCalledTimes(1)
    expect(runMock).toHaveBeenCalledTimes(1)
  })

  it("does not refund when Medusa would refuse to cancel the order", async () => {
    const h = createHarness("pending", { payments: paid(), fulfillments: [{ canceled_at: null }] })
    const res = await cancel(h, true)
    expect(res.ok).toBe(false)
    expect(refundMock).not.toHaveBeenCalled()
  })

  it("reports an authorization that was not released, then releases it on retry", async () => {
    const h = createHarness("pending", { payments: [{ id: "pay_auth", captures: [], canceled_at: null }] })
    const res = await cancel(h, true)
    expect(res).toMatchObject({ ok: false, code: "payment_cancel_failed" })
    h.order.status = "canceled"
    expect((await cancel(h, true)).ok).toBe(true)
    expect(h.cancelPayment).toHaveBeenCalledWith("pay_auth")
  })

  it("resumes a refund the server never finished, instead of calling it refunded", async () => {
    const payments = paid()
    payments[0].refunds = [{ amount: 25.5, status: "pending", idempotency_key: "order-cancel:pay_1:25.5" }]
    const h = createHarness("pending", { payments })
    refundMock.mockRejectedValueOnce(new Error("still in progress"))
    expect(await cancel(h, true)).toMatchObject({ ok: false, code: "payment_cancel_failed" })
    refundMock.mockImplementationOnce(async () => {
      payments[0].refunds![0].status = "succeeded"
    })
    expect((await cancel(h, true)).ok).toBe(true)
    expect(refundMock.mock.calls[1][0].input).toMatchObject([
      { amount: 25.5, idempotency_key: "order-cancel:pay_1:25.5" },
    ])
  })

  it("stops when an earlier refund cannot be matched to a request", async () => {
    const payments = paid()
    payments[0].refunds = [{ amount: 5, status: "pending", idempotency_key: null }]
    const res = await cancel(createHarness("pending", { payments }), true)
    expect(res.error).toContain("never confirmed")
    expect(refundMock).not.toHaveBeenCalled()
  })

  it("does not cancel while PayPal is still processing the payment", async () => {
    const res = await cancel(createHarness("pending", { sessions: [{ status: "pending_authorization" }] }), true)
    expect(res).toMatchObject({ ok: false, code: "payment_cancel_failed" })
    expect(runMock).not.toHaveBeenCalled()
  })
})
