import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { describe, expect, it, vi } from "vitest"
import { enforceAdminAccessPolicy } from "../../api/middlewares"
import { DEFAULT_RATE_LIMITS } from "../../api/rate-limit"
import { processPayPalWebhook } from "../../api/webhooks/paypal/route"
import { processStripeWebhook } from "../../api/webhooks/stripe/route"
import { FULFIL_MODULE } from "../../modules/fulfil"
import { POD_MODULE } from "../../modules/pod"
import { requireAdminRoles } from "../admin-rbac"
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

function makeMockAdminReq(roleValue: unknown): MedusaRequest {
  return {
    auth_context: { actor_id: "usr_1" },
    scope: {
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.PG_CONNECTION) {
          return {
            async raw() {
              return {
                rows: [{ metadata: roleValue === undefined ? {} : { pod_role: roleValue } }],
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

  it("requireAdminRoles enforces owner/catalog/ops permissions and fails closed on unknown roles", async () => {
    const ownerCheck = requireAdminRoles(["owner"])
    const catalogCheck = requireAdminRoles(["owner", "catalog"])

    // Unset pod_role defaults to owner for bootstrap compatibility
    {
      const next = vi.fn()
      const { res, state } = makeRes()
      await ownerCheck(makeMockAdminReq(undefined), res, next)
      expect(next).toHaveBeenCalledTimes(1)
      expect(state.statusCode).toBeNull()
    }

    // Catalog role allowed on catalog route, refused on owner-only route
    {
      const next = vi.fn()
      const { res, state } = makeRes()
      await catalogCheck(makeMockAdminReq("catalog"), res, next)
      expect(next).toHaveBeenCalledTimes(1)
      expect(state.statusCode).toBeNull()
    }
    {
      const next = vi.fn()
      const { res, state } = makeRes()
      await ownerCheck(makeMockAdminReq("catalog"), res, next)
      expect(next).not.toHaveBeenCalled()
      expect(state.statusCode).toBe(403)
    }

    // Unknown role fails closed
    {
      const next = vi.fn()
      const { res, state } = makeRes()
      await catalogCheck(makeMockAdminReq("intern"), res, next)
      expect(next).not.toHaveBeenCalled()
      expect(state.statusCode).toBe(403)
    }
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
    for (const [idx, eventType] of [
      "CUSTOMER.DISPUTE.CREATED",
      "PAYMENT.CAPTURE.REFUNDED",
      "PAYMENT.CAPTURE.REVERSED",
    ].entries()) {
      const body = JSON.stringify({
        id: `WH-PP-${idx}`,
        event_type: eventType,
        resource: { id: "cap_99", custom_id: "order_pp_1" },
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
      "dispute:order_pp_1:cap_99",
      "refund:order_pp_1:cap_99",
      "refund:order_pp_1:cap_99",
    ])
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
})
