import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { describe, expect, it, vi } from "vitest"
import middlewareConfig, { enforceAdminAccessPolicy } from "../../api/middlewares"
import { DEFAULT_RATE_LIMITS } from "../../api/rate-limit"
import { payPalAlertCaptureIds, processPayPalWebhook } from "../../api/webhooks/paypal/route"
import { processStripeWebhook } from "../../api/webhooks/stripe/route"
import { FULFIL_MODULE } from "../../modules/fulfil"
import { POD_MODULE } from "../../modules/pod"
import { adminRolesFor, enforceAdminRolePolicy } from "../admin-rbac"
import { recordPaymentAlert } from "../payment-alerts"
import { buildPaymentProvidersConfig } from "../payment-config"
import { buildPayPalSigningString, signStripePayload } from "../webhook-verify"
import { createSign, generateKeyPairSync } from "node:crypto"

function makeRes() {
  const state: { statusCode: number | null; body: unknown } = { statusCode: null, body: null }
  const res = {
    status(code: number) {
      state.statusCode = code
      return this
    },
    json(payload: unknown) {
      state.body = payload
      return this
    },
  } as unknown as MedusaResponse
  return { res, state }
}

function makeMockAdminReq(
  roleValue: unknown,
  extra: { isFirst?: boolean; method?: string; originalUrl?: string } = {}
): MedusaRequest {
  return {
    method: extra.method ?? "GET",
    originalUrl: extra.originalUrl ?? "/admin/orders",
    auth_context: { actor_id: "usr_1" },
    scope: {
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.PG_CONNECTION) {
          return {
            async raw() {
              return {
                rows: [
                  {
                    metadata: roleValue === undefined ? {} : { pod_role: roleValue },
                    is_first: extra.isFirst ?? false,
                  },
                ],
              }
            },
          }
        }
        throw new Error(`Unexpected resolve: ${key}`)
      },
    },
  } as unknown as MedusaRequest
}

describe("P0 security hardening, RBAC, and async payment alerts", () => {
  it("configures dedicated rate limits for admin auth", () => {
    expect(DEFAULT_RATE_LIMITS.adminAuth.max).toBeLessThanOrEqual(15)
    expect(DEFAULT_RATE_LIMITS.adminAuthEmail.max).toBeLessThanOrEqual(10)
  })

  it("enforceAdminAccessPolicy fails closed in production when host or IP does not match", () => {
    const prevEnv = process.env.NODE_ENV
    const prevHost = process.env.ADMIN_DOMAIN
    const prevIps = process.env.ADMIN_ALLOW_IPS
    process.env.NODE_ENV = "production"
    process.env.ADMIN_DOMAIN = "admin.example.com"
    process.env.ADMIN_ALLOW_IPS = "203.0.113.10"

    try {
      const next = vi.fn()
      const { res, state } = makeRes()
      enforceAdminAccessPolicy(
        {
          headers: { host: "shop.example.com" },
          socket: { remoteAddress: "203.0.113.10" },
        } as unknown as MedusaRequest,
        res,
        next
      )
      expect(next).not.toHaveBeenCalled()
      expect(state.statusCode).toBe(403)
    } finally {
      process.env.NODE_ENV = prevEnv
      if (prevHost === undefined) delete process.env.ADMIN_DOMAIN
      else process.env.ADMIN_DOMAIN = prevHost
      if (prevIps === undefined) delete process.env.ADMIN_ALLOW_IPS
      else process.env.ADMIN_ALLOW_IPS = prevIps
    }
  })

  it("the admin policy is the only role check and still covers every route that had its own", async () => {
    const call = async (role: unknown, method: string, originalUrl: string, isFirst = false) => {
      const next = vi.fn()
      const { res, state } = makeRes()
      await enforceAdminRolePolicy(makeMockAdminReq(role, { method, originalUrl, isFirst }), res, next)
      return next.mock.calls.length === 1 ? 200 : state.statusCode
    }
    const mounted = middlewareConfig.routes?.find((r) => r.matcher === "/admin*")
    expect(mounted?.middlewares).toContain(enforceAdminRolePolicy)

    const routes: Array<[string, string, string[]]> = [
      ["POST", "/admin/fulfil/settings/pause", ["owner", "ops"]],
      ["POST", "/admin/fulfil/suppliers/import", ["owner", "ops"]],
      ["POST", "/admin/fulfil/orders/order_1/cancel", ["owner", "ops"]],
      ["POST", "/admin/fulfil/orders/order_1/reroute", ["owner", "ops"]],
      ["POST", "/admin/fulfil/orders/order_1/retry", ["owner", "ops"]],
      ["GET", "/admin/newsletter/export", ["owner"]],
      ["POST", "/admin/pod/catalog/media", ["owner", "catalog"]],
      ["GET", "/admin/pod/catalog", ["owner", "catalog"]],
      ["POST", "/admin/pod/catalog/bulk", ["owner", "catalog"]],
    ]
    for (const [method, path, allowed] of routes) {
      for (const role of ["owner", "ops", "support", "catalog", "intern", undefined]) {
        const expected = allowed.includes(String(role)) ? 200 : 403
        expect(await call(role, method, path), `${role} ${method} ${path}`).toBe(expected)
      }
      // Without a role, only the first admin account is the owner.
      expect(await call(undefined, method, path, true)).toBe(200)
    }
  })

  it("admin policy is owner-only unless a rule says otherwise", async () => {
    for (const [method, path] of [
      ["POST", "/admin/users/usr_2"],
      ["POST", "/admin/users/me"],
      ["GET", "/admin/users"],
      ["POST", "/admin/invites"],
      ["POST", "/admin/api-keys"],
      ["DELETE", "/admin/products-export"],
      ["GET", "/admin/a-route-added-later"],
      ["GET", "/admin/newsletter"],
    ]) {
      expect(adminRolesFor(method, path), `${method} ${path}`).toEqual(["owner"])
    }
    expect(adminRolesFor("POST", "/admin/invites/accept?token=x")).toBe("public")
    expect(adminRolesFor("GET", "/admin/users/me")).toContain("support")
    for (const path of ["/admin/payments/pay_1/refund", "/ADMIN/Payments/pay_1/refund/"]) {
      expect(adminRolesFor("POST", path)).toEqual(["owner", "ops"])
    }

    const call = async (role: unknown, method: string, originalUrl: string) => {
      const next = vi.fn()
      const { res, state } = makeRes()
      await enforceAdminRolePolicy(makeMockAdminReq(role, { method, originalUrl }), res, next)
      return next.mock.calls.length === 1 ? 200 : state.statusCode
    }
    expect(await call("support", "GET", "/admin/orders/order_1")).toBe(200)
    expect(await call("support", "POST", "/admin/payments/pay_1/refund")).toBe(403)
    expect(await call("catalog", "GET", "/admin/customers")).toBe(403)
    expect(await call("ops", "POST", "/admin/payments/pay_1/refund")).toBe(200)
    expect(await call(undefined, "GET", "/admin/orders")).toBe(403)
  })

  it("allows disabling Stripe automaticPaymentMethods via STRIPE_AUTOMATIC_PAYMENT_METHODS=0", () => {
    const disabled = buildPaymentProvidersConfig({
      NODE_ENV: "production",
      STRIPE_API_KEY: "sk_test_123",
      STRIPE_AUTOMATIC_PAYMENT_METHODS: "0",
    }).find((p) => p.id === "stripe")
    expect(disabled?.options).toMatchObject({ capture: false, automaticPaymentMethods: false })
  })

  it("enqueues Stripe fulfilment asynchronously and triggers alerts on dispute, refund, and cancel", async () => {
    const rows = new Map<string, Record<string, unknown>>()
    const podService = {
      async listPodWebhookEvents(f: { dedupe_key?: string }) {
        return f.dedupe_key && rows.has(f.dedupe_key) ? [rows.get(f.dedupe_key)] : []
      },
      async createPodWebhookEvents(input: { dedupe_key: string } & Record<string, unknown>) {
        const row = { id: `podwhk_${input.dedupe_key}`, ...input }
        rows.set(input.dedupe_key, row)
        return row
      },
      async deletePodWebhookEvents(id: string) {
        for (const [k, v] of rows) if (v.id === id) rows.delete(k)
      },
    }
    const container = {
      resolve(key: string) {
        if (key === POD_MODULE) return podService
        throw new Error(`Unexpected resolve: ${key}`)
      },
    }

    const secret = "whsec_test_secret_123"
    const nowSec = 1790000000

    const enqueued: string[] = []
    const okBody = JSON.stringify({
      id: "evt_stripe_fulfil_1",
      type: "payment_intent.succeeded",
      data: { object: { id: "pi_1", metadata: { order_id: "order_123" } } },
    })
    const okRes = await processStripeWebhook(container, {
      rawBody: okBody,
      signatureHeader: signStripePayload(okBody, secret, nowSec),
      secret,
      nowSeconds: nowSec + 1,
      onFulfilOrder: async (orderId) => {
        enqueued.push(orderId)
      },
    })
    expect(okRes.status).toBe(200)
    expect(enqueued).toEqual(["order_123"])

    const alerts: string[] = []
    for (const [idx, type] of [
      "charge.dispute.created",
      "charge.refunded",
      "payment_intent.canceled",
    ].entries()) {
      const body = JSON.stringify({
        id: `evt_stripe_alert_${idx}`,
        type,
        data: { object: { id: "dp_1", payment_intent: "pi_1", metadata: { order_id: "order_123" } } },
      })
      const res = await processStripeWebhook(container, {
        rawBody: body,
        signatureHeader: signStripePayload(body, secret, nowSec),
        secret,
        nowSeconds: nowSec + 2,
        onPaymentAlert: async (a) => {
          alerts.push(`${a.kind}:${a.orderId}`)
          return {}
        },
      })
      expect(res.status).toBe(200)
      expect(res.body.alert_recorded).toBe(true)
    }
    expect(alerts).toEqual([
      "dispute:order_123",
      "refund:order_123",
      "payment_canceled:order_123",
    ])
  })

  it("triggers PayPal alerts for dispute and refund/reversal webhooks", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    })
    const rows = new Map<string, Record<string, unknown>>()
    const container = {
      resolve(key: string) {
        if (key === POD_MODULE) {
          return {
            async listPodWebhookEvents(f: { dedupe_key?: string }) {
              return f.dedupe_key && rows.has(f.dedupe_key) ? [rows.get(f.dedupe_key)] : []
            },
            async createPodWebhookEvents(input: { dedupe_key: string } & Record<string, unknown>) {
              const row = { id: `podwhk_${input.dedupe_key}`, ...input }
              rows.set(input.dedupe_key, row)
              return row
            },
            async deletePodWebhookEvents(id: string) {
              for (const [k, v] of rows) if (v.id === id) rows.delete(k)
            },
          }
        }
        throw new Error(`Unexpected resolve: ${key}`)
      },
    }

    const alerts: string[] = []
    // Shapes from PayPal's API reference: our custom_id holds the payment session, never the order.
    const cases = [
      [
        "CUSTOMER.DISPUTE.CREATED",
        {
          dispute_id: "PP-D-1",
          reason: "UNAUTHORISED",
          disputed_transactions: [{ buyer_transaction_id: "buyer_1", seller_transaction_id: "CAP99" }],
        },
      ],
      [
        "PAYMENT.CAPTURE.REFUNDED",
        {
          id: "REFUND1",
          custom_id: "payses_1",
          links: [
            { rel: "self", href: "https://api.paypal.com/v2/payments/refunds/REFUND1" },
            { rel: "up", href: "https://api.paypal.com/v2/payments/captures/CAP99" },
          ],
        },
      ],
      // A PayPal order ID in order_id is not one of our orders.
      ["PAYMENT.CAPTURE.REVERSED", { id: "CAP99", custom_id: "payses_1", order_id: "5O190127TN364715T" }],
    ] as const
    for (const [idx, [eventType, resource]] of cases.entries()) {
      const body = JSON.stringify({
        id: `WH-PP-${idx}`,
        event_type: eventType,
        resource,
      })
      const sigStr = buildPayPalSigningString({
        transmissionId: `tx-${idx}`,
        transmissionTime: "2026-12-21T00:00:00Z",
        webhookId: "WH-ID-1",
        rawBody: body,
      })
      const signer = createSign("RSA-SHA256")
      signer.update(sigStr, "utf8")
      signer.end()
      const res = await processPayPalWebhook(container, {
        rawBody: body,
        headers: {
          transmissionId: `tx-${idx}`,
          transmissionTime: "2026-12-21T00:00:00Z",
          transmissionSig: signer.sign(privateKey, "base64"),
          certUrl: "https://api.sandbox.paypal.com/v1/notifications/certs/CERT-1",
          authAlgo: "SHA256withRSA",
        },
        webhookId: "WH-ID-1",
        certFetcher: async () => publicKey,
        onPaymentAlert: async (a) => {
          alerts.push(`${a.kind}:${a.orderId}:${a.paymentRef}`)
          return {}
        },
      })
      expect(res.status).toBe(200)
      expect(res.body.alert_recorded).toBe(true)
    }
    expect(alerts).toEqual([
      "dispute:null:CAP99",
      "refund:null:CAP99",
      "refund:null:CAP99",
    ])
  })

  it("finds the capture in payloads recorded from the PayPal Sandbox", () => {
    expect(
      payPalAlertCaptureIds("CUSTOMER.DISPUTE.CREATED", {
        dispute_id: "PP-000-042-663-135",
        disputed_transactions: [{ seller_transaction_id: "00D10444LD479031K", items: [] }],
        links: [
          { rel: "self", href: "https://api.sandbox.paypal.com/v1/customer/disputes/PP-000-042-663-135" },
        ],
      })
    ).toEqual(["00D10444LD479031K"])

    const refund = {
      id: "8VC964970N548345V",
      links: [
        { rel: "self", href: "https://api.sandbox.paypal.com/v1/payments/refund/8VC964970N548345V" },
        { rel: "capture", href: "https://api.sandbox.paypal.com/v1/payments/capture/5LK72275CG489890D" },
      ],
    }
    expect(payPalAlertCaptureIds("PAYMENT.CAPTURE.REFUNDED", refund)).toEqual(["5LK72275CG489890D"])
    expect(
      payPalAlertCaptureIds("PAYMENT.CAPTURE.REFUNDED", { id: refund.id, capture_id: "5LK72275CG489890D" })
    ).toEqual(["5LK72275CG489890D"])
  })

  it("recordPaymentAlert holds pending fulfilment requests and flags order state", async () => {
    const updatedStates: Array<Record<string, unknown>> = []
    const auditLogs: Array<Record<string, unknown>> = []
    const requestStatusUpdates: Array<Record<string, unknown>> = []

    const fulfilService = {
      async listFulfilRequests() {
        return [{ id: "flreq_1", status: "scheduled" }]
      },
      async transitionRequestStatusAtomic(input: Record<string, unknown>) {
        requestStatusUpdates.push(input)
        return { transitioned: true, previousStatus: "scheduled" }
      },
      async listFulfilOrderStates() {
        return [{ id: "flord_1", order_id: "order_1", status: "scheduled" }]
      },
      async updateFulfilOrderStates(data: Record<string, unknown>) {
        updatedStates.push(data)
        return data
      },
      async createFulfilAuditLogs(data: Record<string, unknown>) {
        auditLogs.push(data)
        return data
      },
    }

    const pg = {
      async raw(_sql: string, params: unknown[]) {
        if (String(_sql).includes('update "fulfil_request"')) {
          return { rows: [{ id: "flreq_1", status: "held_for_review" }] }
        }
        return { rows: [] }
      },
    }

    const container = {
      resolve(key: string) {
        if (key === FULFIL_MODULE) return fulfilService
        if (key === ContainerRegistrationKeys.PG_CONNECTION) return pg
        throw new Error(`Unexpected resolve: ${key}`)
      },
    }

    const outcome = await recordPaymentAlert(container, {
      provider: "stripe",
      kind: "dispute",
      eventId: "evt_d1",
      eventType: "charge.dispute.created",
      orderId: "order_1",
      paymentRef: "pi_1",
      reason: "fraudulent",
    })

    expect(outcome).toEqual({ order_id: "order_1", held_requests: 1, flagged: true })
    expect(updatedStates[0]).toMatchObject({
      id: "flord_1",
      status: "needs_attention",
    })
    expect(auditLogs).toHaveLength(1)
  })

  it("ignores refunds the shop made itself and holds the order for any other refund", async () => {
    const run = async (ourRefunds: number, refundedTotal: number | null) => {
      let looked = false
      const container = {
        resolve(key: string) {
          if (key === ContainerRegistrationKeys.PG_CONNECTION) {
            return {
              async raw(sql: string) {
                return sql.includes('from "refund"') ? { rows: [{ total: String(ourRefunds) }] } : { rows: [] }
              },
            }
          }
          if (key === FULFIL_MODULE) {
            looked = true
            return {
              listFulfilRequests: async () => [],
              listFulfilOrderStates: async () => [],
              createFulfilAuditLogs: async () => ({}),
            }
          }
          throw new Error(`Unexpected resolve: ${key}`)
        },
      }
      const outcome = await recordPaymentAlert(container, {
        provider: "paypal",
        kind: "refund",
        eventId: "e",
        eventType: "PAYMENT.CAPTURE.REFUNDED",
        orderId: "order_1",
        paymentRef: "CAP1",
        reason: "r",
        refundedTotal,
      })
      expect(Boolean(outcome.suppressed)).toBe(!looked)
      return looked ? "alert" : "ignored"
    }
    expect(await run(5, 5)).toBe("ignored")
    expect(await run(21.14, 21.14)).toBe("ignored")
    expect(await run(5, 21.14)).toBe("alert")
    expect(await run(0, 5)).toBe("alert")
    // Unknown total: a false alarm is cheaper than printing a refunded order.
    expect(await run(5, null)).toBe("alert")
  })
})
