import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import PayPalPaymentProviderService, { toPayPalAmount } from "../service"

type Call = { method: string; path: string; body: unknown; requestId: string | null }
type Reply = { status?: number; body?: unknown } | Error

const calls: Call[] = []
let replies: Record<string, Reply[]>

function provider() {
  return new PayPalPaymentProviderService(
    {},
    { clientId: "c", clientSecret: "s", storeUrl: "https://shop.example.com/", brandName: "Shop" }
  )
}

const order = (over: Record<string, unknown> = {}, captures?: unknown[]) => ({
  id: "ORDER123",
  status: "APPROVED",
  purchase_units: [
    {
      custom_id: "payses_1",
      amount: { currency_code: "USD", value: "34.95" },
      ...(captures ? { payments: { captures } } : {}),
    },
  ],
  ...over,
})
const capture = { id: "CAPTURE1", status: "COMPLETED", custom_id: "payses_1", amount: { value: "34.95" } }
const session = { id: "ORDER123", session_id: "payses_1", amount: "34.95", currency_code: "USD" }

beforeEach(() => {
  calls.length = 0
  replies = {}
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname
    if (path === "/v1/oauth2/token") {
      return new Response(JSON.stringify({ access_token: "t", expires_in: 3600 }))
    }
    const key = `${init.method} ${path}`
    const headers = init.headers as Record<string, string>
    calls.push({
      method: String(init.method),
      path,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      requestId: headers["PayPal-Request-Id"] ?? null,
    })
    const reply = replies[key]?.shift()
    if (!reply) throw new Error(`Unexpected call ${key}`)
    if (reply instanceof Error) throw reply
    return new Response(reply.body === undefined ? "" : JSON.stringify(reply.body), {
      status: reply.status ?? 200,
    })
  })
})
afterEach(() => vi.unstubAllGlobals())

const issue = (status: number, name: string) => ({ status, body: { name, details: [{ issue: name }] } })

describe("PayPal provider", () => {
  it("creates a CAPTURE order tied to the session, with return links to this shop", async () => {
    replies["POST /v2/checkout/orders"] = [
      { body: order({ status: "PAYER_ACTION_REQUIRED", links: [{ rel: "payer-action", href: "https://www.paypal.com/x" }] }) },
    ]
    const out = await provider().initiatePayment({
      amount: 34.95,
      currency_code: "usd",
      data: { session_id: "payses_1" },
      context: { idempotency_key: "payses_1" },
    })
    const body = calls[0].body as Record<string, never>
    expect(body).toMatchObject({
      intent: "CAPTURE",
      purchase_units: [{ custom_id: "payses_1", amount: { currency_code: "USD", value: "34.95" } }],
    })
    expect(JSON.stringify(body)).toContain("https://shop.example.com/checkout?paypal=approved")
    expect(out.data).toMatchObject({ id: "ORDER123", approve_url: "https://www.paypal.com/x" })
  })

  it("captures an approved order once, with a stable request id", async () => {
    replies["GET /v2/checkout/orders/ORDER123"] = [{ body: order() }]
    replies["POST /v2/checkout/orders/ORDER123/capture"] = [{ body: order({ status: "COMPLETED" }, [capture]) }]
    const out = await provider().authorizePayment({ data: session })
    expect(out.status).toBe("captured")
    expect(out.data).toMatchObject({ capture_id: "CAPTURE1" })
    expect(calls[1].requestId).toBe("capture-ORDER123")
  })

  it("does not charge when the shopper never approved", async () => {
    replies["GET /v2/checkout/orders/ORDER123"] = [{ body: order({ status: "PAYER_ACTION_REQUIRED" }) }]
    const out = await provider().authorizePayment({ data: session })
    expect(out.status).toBe("requires_more")
    expect(calls).toHaveLength(1)
  })

  it("refuses an order whose amount differs from the session", async () => {
    replies["GET /v2/checkout/orders/ORDER123"] = [{ body: order() }]
    const out = await provider().authorizePayment({ data: { ...session, amount: "99.00" } })
    expect(out.status).toBe("error")
    expect(calls.some((c) => c.path.endsWith("/capture"))).toBe(false)
  })

  it("reports a decline as not approved", async () => {
    replies["GET /v2/checkout/orders/ORDER123"] = [{ body: order() }]
    replies["POST /v2/checkout/orders/ORDER123/capture"] = [issue(422, "INSTRUMENT_DECLINED")]
    const out = await provider().authorizePayment({ data: session })
    expect(out.status).toBe("requires_more")
  })

  it("asks PayPal what happened when the capture reply is lost", async () => {
    replies["GET /v2/checkout/orders/ORDER123"] = [
      { body: order() },
      { body: order({ status: "COMPLETED" }, [capture]) },
    ]
    replies["POST /v2/checkout/orders/ORDER123/capture"] = [new Error("socket hang up")]
    const out = await provider().authorizePayment({ data: session })
    expect(out.status).toBe("captured")
  })

  it("throws when the outcome stays unknown, instead of guessing", async () => {
    replies["GET /v2/checkout/orders/ORDER123"] = [{ body: order() }, { body: order() }]
    replies["POST /v2/checkout/orders/ORDER123/capture"] = [new Error("socket hang up")]
    await expect(provider().authorizePayment({ data: session })).rejects.toThrow(/confirm/)
  })

  it("keeps an eCheck pending until PayPal settles it", async () => {
    replies["GET /v2/checkout/orders/ORDER123"] = [
      { body: order({ status: "COMPLETED" }, [{ ...capture, status: "PENDING" }]) },
    ]
    const out = await provider().authorizePayment({ data: session })
    expect(out.status).toBe("pending_authorization")
  })

  it("really refunds, for the asked amount, and reports PayPal's refusal", async () => {
    replies["POST /v2/payments/captures/CAPTURE1/refund"] = [
      { body: { id: "R1" } },
      { body: { id: "R2" } },
      issue(422, "REFUND_NOT_ALLOWED"),
    ]
    const data = { ...session, capture_id: "CAPTURE1" }
    await provider().refundPayment({ data, amount: 10, context: { idempotency_key: "ref_1" } })
    expect(calls[0]).toMatchObject({
      body: { amount: { currency_code: "USD", value: "10.00" } },
      requestId: "refund-ref_1",
    })
    await provider().refundPayment({
      data,
      amount: { value: "5", precision: 20 } as unknown as number,
      context: { idempotency_key: "ref_2" },
    })
    expect(calls[1]).toMatchObject({
      body: { amount: { currency_code: "USD", value: "5.00" } },
      requestId: "refund-ref_2",
    })
    await expect(provider().refundPayment({ data, amount: 10, context: {} })).rejects.toThrow(/refund/i)
  })

  it("gives the money back when Medusa rolls the order back after capture", async () => {
    replies["GET /v2/checkout/orders/ORDER123"] = [{ body: order({ status: "COMPLETED" }, [capture]) }]
    replies["POST /v2/payments/captures/CAPTURE1/refund"] = [{ body: {} }]
    await provider().cancelPayment({ data: session })
    expect(calls.at(-1)?.path).toBe("/v2/payments/captures/CAPTURE1/refund")
  })

  it("believes PayPal's API over the webhook payload", async () => {
    const forged = {
      event_type: "PAYMENT.CAPTURE.COMPLETED",
      resource: { id: "CAPTURE9", custom_id: "payses_victim", amount: { value: "1.00" } },
    }
    const payload = { data: forged, rawData: "", headers: {} }
    replies["GET /v2/payments/captures/CAPTURE9"] = [
      issue(404, "INVALID_RESOURCE_ID"),
      { body: { ...capture, id: "CAPTURE9" } },
    ]
    expect((await provider().getWebhookActionAndData(payload)).action).toBe("not_supported")
    expect(await provider().getWebhookActionAndData(payload)).toEqual({
      action: "captured",
      data: { session_id: "payses_1", amount: 34.95 },
    })
  })

  it("formats amounts the way PayPal expects", () => {
    expect(toPayPalAmount(10, "USD")).toBe("10.00")
    expect(toPayPalAmount({ numeric: 10.5 }, "USD")).toBe("10.50")
    expect(toPayPalAmount(1200, "JPY")).toBe("1200")
    expect(() => toPayPalAmount(0, "USD")).toThrow()
  })

  it("treats a busy answer as unknown, not as a refusal", async () => {
    replies["GET /v2/checkout/orders/ORDER123"] = [{ body: order() }, { body: order() }]
    replies["POST /v2/checkout/orders/ORDER123/capture"] = [issue(409, "PREVIOUS_REQUEST_IN_PROGRESS")]
    await expect(provider().authorizePayment({ data: session })).rejects.toThrow(/Could not confirm/)
  })

  it("gives the money back when a session that was captured is replaced", async () => {
    replies["GET /v2/checkout/orders/ORDER123"] = [{ body: order({ status: "COMPLETED" }, [capture]) }]
    replies["POST /v2/payments/captures/CAPTURE1/refund"] = [{ body: { id: "R1" } }]
    await provider().deletePayment({ data: session })
    expect(calls[1].requestId).toBe("cancel-CAPTURE1")
  })

  it("replaces an unpaid session, and one PayPal cannot be asked about, without a refund", async () => {
    replies["GET /v2/checkout/orders/ORDER123"] = [{ body: order() }, new Error("offline")]
    await provider().deletePayment({ data: session })
    await provider().deletePayment({ data: session })
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0)
  })

  it("refuses to replace a payment PayPal is still processing", async () => {
    replies["GET /v2/checkout/orders/ORDER123"] = [{ body: order({}, [{ ...capture, status: "PENDING" }]) }]
    await expect(provider().deletePayment({ data: session })).rejects.toThrow(/still processing/)
  })
})
