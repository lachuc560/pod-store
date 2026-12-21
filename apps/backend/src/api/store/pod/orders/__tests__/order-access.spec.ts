import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import {
  createOrderAccessToken,
  ORDER_ACCESS_TOKEN_TTL_MS,
  type OrderGraphRow,
  verifyOrderAccessToken,
  withSignedTrackingLink,
} from "../../../../../lib/order-confirmation-builder"
import { renderOrderCancellationEmailHtml } from "../../../../../lib/order-cancellation-email"
import { POD_MODULE } from "../../../../../modules/pod"
import type { CancelFulfilmentResult } from "../../../../../modules/fulfil/workflow"
import { GET as orderGET } from "../[id]/route"
import { CANCEL_PROOF_REQUIRED_ERROR, POST as cancelPOST, shopperCancelError } from "../cancel/route"
import { POST as trackPOST } from "../track/route"

const cancelMock = vi.fn<(...args: unknown[]) => Promise<CancelFulfilmentResult>>()

vi.mock("../../../../../modules/fulfil/workflow", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../../modules/fulfil/workflow")>()
  return { ...actual, cancelFulfilmentOrder: (...args: unknown[]) => cancelMock(...args) }
})


const ORDER_ID = "order_01FIXTUREACCESS0001"
const EMAIL = "shopper@example.com"
const createdAt = new Date().toISOString()

function makeOrder(overrides: Partial<OrderGraphRow> = {}): OrderGraphRow {
  return {
    id: ORDER_ID,
    display_id: 4242,
    email: EMAIL,
    customer_id: "cus_owner_1",
    currency_code: "usd",
    status: "pending",
    created_at: createdAt,
    total: 30,
    items: [
      {
        id: "ordli_1",
        title: "Custom name ornament",
        variant_title: "3 in",
        quantity: 1,
        unit_price: 30,
        thumbnail: null,
        metadata: { _template: "ornament@1", _data: { name: "Private Name" } },
      },
    ],
    ...overrides,
  }
}

function createScope(order: OrderGraphRow) {
  const notifications: Array<{ to: string; template: string }> = []
  const idem: Array<Record<string, unknown>> = []
  const logs: string[] = []
  const scope = {
    resolve(key: string) {
      if (key === ContainerRegistrationKeys.QUERY) {
        return {
          async graph(input: { filters: Record<string, unknown> }) {
            const f = input.filters
            if (f.id === order.id || f.display_id === order.display_id) return { data: [order] }
            return { data: [] }
          },
        }
      }
      if (key === POD_MODULE) {
        return {
          async listPersonalisationSnapshots() {
            return []
          },
          async listPodIdempotencyKeys(filter: { composite_key?: string }) {
            return idem.filter((r) => r.composite_key === filter.composite_key)
          },
          async createPodIdempotencyKeys(row: Record<string, unknown>) {
            if (idem.some((r) => r.composite_key === row.composite_key)) throw new Error("duplicate key")
            idem.push(row)
            return row
          },
        }
      }
      if (key === Modules.NOTIFICATION) {
        return {
          async createNotifications(input: { to: string; template: string }) {
            notifications.push(input)
          },
        }
      }
      if (key === ContainerRegistrationKeys.LOGGER) {
        return { error: (m: string) => logs.push(m), warn: (m: string) => logs.push(m) }
      }
      throw new Error(`Unexpected resolve: ${key}`)
    },
  }
  return { scope, notifications, logs }
}

function mockRes() {
  const state: { statusCode: number; body: Record<string, unknown> } = { statusCode: 0, body: {} }
  const res = {
    setHeader() {
      return res
    },
    status(code: number) {
      state.statusCode = code
      return res
    },
    json(payload: Record<string, unknown>) {
      state.body = payload
      return res
    },
  } as unknown as MedusaResponse
  return { res, state }
}

function req(
  scope: unknown,
  init: { body?: unknown; headers?: Record<string, string>; params?: unknown; query?: unknown; actor?: string }
) {
  return {
    scope,
    body: init.body ?? {},
    headers: init.headers ?? {},
    params: init.params ?? {},
    query: init.query ?? {},
    ...(init.actor ? { auth_context: { actor_type: "customer", actor_id: init.actor } } : {}),
  } as unknown as MedusaRequest
}

const prevSecret = process.env.COOKIE_SECRET
beforeAll(() => {
  process.env.COOKIE_SECRET = "fixture_cookie_secret_for_order_access_tests"
})
afterAll(() => {
  process.env.COOKIE_SECRET = prevSecret
})
beforeEach(() => {
  cancelMock.mockReset()
})

describe("order access token (item 5)", () => {
  it("is signed with an embedded expiry and bound to the order and email", () => {
    const now = Date.parse("2026-12-01T00:00:00Z")
    const token = createOrderAccessToken(ORDER_ID, EMAIL, { nowMs: now })
    expect(token).toMatch(/^v2\.\d+\.[a-f0-9]{64}$/)
    expect(verifyOrderAccessToken(ORDER_ID, EMAIL, token, { nowMs: now + 1000 })).toBe(true)
    expect(verifyOrderAccessToken(ORDER_ID, "SHOPPER@example.com", token, { nowMs: now })).toBe(true)
    expect(verifyOrderAccessToken("order_01OTHERORDER00000001", EMAIL, token, { nowMs: now })).toBe(false)
    expect(verifyOrderAccessToken(ORDER_ID, "other@example.com", token, { nowMs: now })).toBe(false)
    // Expired after 180 days
    expect(
      verifyOrderAccessToken(ORDER_ID, EMAIL, token, { nowMs: now + ORDER_ACCESS_TOKEN_TTL_MS + 60_000 })
    ).toBe(false)
    // The holder cannot extend the expiry: changing exp breaks the signature
    const [, exp, sig] = token.split(".")
    const extended = `v2.${Number(exp) + 86400 * 365}.${sig}`
    expect(verifyOrderAccessToken(ORDER_ID, EMAIL, extended, { nowMs: now })).toBe(false)
  })

  it("accepts legacy tokens without expiry only for 180 days from the order date", async () => {
    const { createHmac } = await import("node:crypto")
    const legacy = createHmac("sha256", process.env.COOKIE_SECRET as string)
      .update(`${ORDER_ID}|${EMAIL}`, "utf8")
      .digest("hex")
    const orderDate = "2026-10-01T00:00:00Z"
    const day = 86_400_000
    expect(
      verifyOrderAccessToken(ORDER_ID, EMAIL, legacy, {
        orderCreatedAt: orderDate,
        nowMs: Date.parse(orderDate) + 30 * day,
      })
    ).toBe(true)
    expect(
      verifyOrderAccessToken(ORDER_ID, EMAIL, legacy, {
        orderCreatedAt: orderDate,
        nowMs: Date.parse(orderDate) + 181 * day,
      })
    ).toBe(false)
    expect(verifyOrderAccessToken(ORDER_ID, EMAIL, legacy)).toBe(false)
  })

  it("GET /store/pod/orders/:id no longer accepts the email as proof", async () => {
    const { scope } = createScope(makeOrder())
    const byEmail = mockRes()
    await orderGET(req(scope, { params: { id: ORDER_ID }, query: { email: EMAIL } }), byEmail.res)
    expect(byEmail.state.statusCode).toBe(404)

    const byToken = mockRes()
    await orderGET(
      req(scope, {
        params: { id: ORDER_ID },
        headers: { "x-order-access-token": createOrderAccessToken(ORDER_ID, EMAIL) },
      }),
      byToken.res
    )
    expect(byToken.state.statusCode).toBe(200)

    const byOwner = mockRes()
    await orderGET(req(scope, { params: { id: ORDER_ID }, actor: "cus_owner_1" }), byOwner.res)
    expect(byOwner.state.statusCode).toBe(200)
  })

  it("puts a signed token on the confirmation email's track link", () => {
    const url = "https://shop.example.com/track-order?order=4242"
    const html = `<a class="cta-btn" href="${url}">Track your order</a>`
    const out = withSignedTrackingLink(html, url, ORDER_ID, EMAIL)
    const m = /href="([^"]+)"/.exec(out)
    expect(m).not.toBeNull()
    const href = (m?.[1] ?? "").replace(/&amp;/g, "&")
    const token = decodeURIComponent(new URL(href).searchParams.get("t") || "")
    expect(new URL(href).searchParams.get("order")).toBe("4242")
    expect(verifyOrderAccessToken(ORDER_ID, EMAIL, token)).toBe(true)
  })
})

describe("POST /store/pod/orders/cancel requires proof of possession (items 1 and 3)", () => {
  it("refuses order number + email alone, without calling the workflow", async () => {
    const { scope } = createScope(makeOrder())
    const { res, state } = mockRes()
    await cancelPOST(req(scope, { body: { order_number: "4242", email: EMAIL } }), res)
    expect(state.statusCode).toBe(403)
    expect(state.body.error).toBe(CANCEL_PROOF_REQUIRED_ERROR)
    expect(cancelMock).not.toHaveBeenCalled()
  })

  it("refuses a token for a different order and a signed-in stranger", async () => {
    const { scope } = createScope(makeOrder())
    const other = mockRes()
    await cancelPOST(
      req(scope, {
        body: {
          order_number: "4242",
          access_tokens: [createOrderAccessToken("order_01OTHERORDER00000001", EMAIL)],
        },
      }),
      other.res
    )
    expect(other.state.statusCode).toBe(403)

    const stranger = mockRes()
    await cancelPOST(req(scope, { body: { order_number: "4242" }, actor: "cus_someone_else" }), stranger.res)
    expect(stranger.state.statusCode).toBe(403)
    expect(cancelMock).not.toHaveBeenCalled()
  })

  it("cancels with the emailed token, sends one cancellation email, and returns private details", async () => {
    const { scope, notifications } = createScope(makeOrder())
    cancelMock.mockResolvedValue({ ok: true, statusCode: 200, status: "cancelled", cancelledAt: createdAt })
    const token = createOrderAccessToken(ORDER_ID, EMAIL)

    const { res, state } = mockRes()
    await cancelPOST(req(scope, { body: { order_number: "4242", access_token: token } }), res)
    expect(state.statusCode).toBe(200)
    expect(state.body.cancelled).toBe(true)
    expect(cancelMock).toHaveBeenCalledTimes(1)
    expect(notifications.map((n) => n.template)).toEqual(["order-cancelled"])
    expect(notifications[0].to).toBe(EMAIL)

    // Retry sends no second email
    const again = mockRes()
    await cancelPOST(req(scope, { body: { order_number: "4242", access_token: token } }), again.res)
    expect(notifications).toHaveLength(1)
  })

  it("lets the signed-in owner cancel", async () => {
    const { scope } = createScope(makeOrder())
    cancelMock.mockResolvedValue({ ok: true, statusCode: 200, status: "cancelled", cancelledAt: createdAt })
    const { res, state } = mockRes()
    await cancelPOST(req(scope, { body: { order_number: "4242" }, actor: "cus_owner_1" }), res)
    expect(state.statusCode).toBe(200)
  })

  it("maps workflow failures to fixed messages and logs the internal detail", async () => {
    const { scope, logs } = createScope(makeOrder())
    const detail = 'Cancellation requires operator attention: [merchize:flreq_123 (timeout at https://api.supplier.example)]'
    cancelMock.mockResolvedValue({
      ok: false,
      statusCode: 409,
      status: "cancellation_needs_attention",
      code: "needs_attention",
      error: detail,
    })
    const { res, state } = mockRes()
    await cancelPOST(
      req(scope, { body: { order_number: "4242", access_token: createOrderAccessToken(ORDER_ID, EMAIL) } }),
      res
    )
    expect(state.statusCode).toBe(409)
    expect(state.body.error).toBe("We could not finish cancelling this order online. Contact support.")
    expect(JSON.stringify(state.body)).not.toContain("flreq_123")
    expect(logs.join("\n")).toContain("flreq_123")

    expect(shopperCancelError({ ok: false, statusCode: 409, code: "not_cancelled", error: "merchize: refused" }).error).toBe(
      "This order can no longer be canceled online. Contact support."
    )
    expect(shopperCancelError({ ok: false, statusCode: 409, code: "window_closed" }).error).toBe(
      "This order can no longer be canceled online. Contact support."
    )
    expect(shopperCancelError({ ok: false, statusCode: 502, code: "payment_cancel_failed" }).error).toBe(
      "We could not finish cancelling this order online. Contact support."
    )
  })
})

describe("POST /store/pod/orders/track hides personalization without proof (item 4)", () => {
  it("number + email: status and item titles/quantities only", async () => {
    const { scope } = createScope(makeOrder())
    const { res, state } = mockRes()
    await trackPOST(req(scope, { body: { order_number: "4242", email: EMAIL } }), res)
    expect(state.statusCode).toBe(200)
    const tracking = state.body.tracking as Record<string, unknown>
    expect(tracking.verified_access).toBe(false)
    const item = (tracking.items as Array<Record<string, unknown>>)[0]
    expect(item.title).toBe("Custom name ornament")
    expect(item.quantity).toBe(1)
    expect("answers" in item).toBe(false)
    expect("preview_svg" in item).toBe(false)
    expect(JSON.stringify(state.body)).not.toContain("Private Name")
  })

  it("signed token: includes answers and marks verified access", async () => {
    const { scope } = createScope(makeOrder())
    const { res, state } = mockRes()
    await trackPOST(
      req(scope, { body: { order_number: "4242", access_tokens: [createOrderAccessToken(ORDER_ID, EMAIL)] } }),
      res
    )
    expect(state.statusCode).toBe(200)
    const tracking = state.body.tracking as Record<string, unknown>
    expect(tracking.verified_access).toBe(true)
    expect(JSON.stringify(tracking.items)).toContain("Private Name")
  })

  it("wrong email and no token: uniform 404", async () => {
    const { scope } = createScope(makeOrder())
    const { res, state } = mockRes()
    await trackPOST(req(scope, { body: { order_number: "4242", email: "wrong@example.com" } }), res)
    expect(state.statusCode).toBe(404)
  })
})

describe("cancellation email template", () => {
  it("escapes item titles and links to support for the order", () => {
    const html = renderOrderCancellationEmailHtml({
      storeName: "Shop",
      storefrontUrl: "https://shop.example.com/",
      orderNumber: "#4242",
      lines: [{ title: "<b>Mug</b>", quantity: 2 }],
    })
    expect(html).toContain("Your order is canceled")
    expect(html).toContain("&lt;b&gt;Mug&lt;/b&gt;")
    expect(html).toContain("https://shop.example.com/support?order=4242")
    expect(html).not.toContain("—")
  })
})
