import { createSign, generateKeyPairSync } from "node:crypto"
import { describe, expect, it } from "vitest"
import { processPayPalWebhook } from "../../api/webhooks/paypal/route"
import { processStripeWebhook } from "../../api/webhooks/stripe/route"
import { POD_MODULE } from "../../modules/pod"
import { buildPayPalSigningString, signStripePayload } from "../webhook-verify"

function createMockWebhookContainer() {
  const rows = new Map<string, Record<string, unknown>>()
  const podService = {
    async listPodWebhookEvents(filter: { dedupe_key?: string }) {
      if (filter.dedupe_key && rows.has(filter.dedupe_key)) {
        return [rows.get(filter.dedupe_key)]
      }
      return []
    },
    async createPodWebhookEvents(input: { dedupe_key: string } & Record<string, unknown>) {
      if (rows.has(input.dedupe_key)) {
        const err = new Error("duplicate key value violates unique constraint") as Error & {
          code?: string
        }
        err.code = "23505"
        throw err
      }
      const row = { id: `podwhk_${input.dedupe_key}`, ...input }
      rows.set(input.dedupe_key, row)
      return row
    },
    async deletePodWebhookEvents(id: string) {
      for (const [key, row] of rows) {
        if (row.id === id) rows.delete(key)
      }
    },
  }

  return {
    rows,
    container: {
      resolve(key: string) {
        if (key === POD_MODULE) return podService
        throw new Error(`Unexpected resolve: ${key}`)
      },
    },
  }
}

describe("Stripe webhook handler", () => {
  const secret = "fixture_stripe_signing_secret_value"
  const nowSec = 1790000000
  const fixtureBody = JSON.stringify({
    id: "evt_fixture_stripe_001",
    type: "payment_intent.succeeded",
    data: { object: { id: "pi_fixture_123", amount: 3495 } },
  })

  it("accepts a signed payload once and treats a replay idempotently", async () => {
    const { container, rows } = createMockWebhookContainer()
    const sig = signStripePayload(fixtureBody, secret, nowSec)

    const first = await processStripeWebhook(container, {
      rawBody: fixtureBody,
      signatureHeader: sig,
      secret,
      nowSeconds: nowSec + 5,
    })
    expect(first.status).toBe(200)
    expect(first.body.received).toBe(true)
    expect(first.body.duplicate).toBe(false)
    expect(rows.size).toBe(1)

    // Replay of identical signed event returns 200 duplicate:true without creating a second record
    const replay = await processStripeWebhook(container, {
      rawBody: fixtureBody,
      signatureHeader: sig,
      secret,
      nowSeconds: nowSec + 10,
    })
    expect(replay.status).toBe(200)
    expect(replay.body.received).toBe(true)
    expect(replay.body.duplicate).toBe(true)
    expect(rows.size).toBe(1)
  })

  it("rejects a bad signature, tampered body, or stale timestamp", async () => {
    const { container, rows } = createMockWebhookContainer()
    const validSig = signStripePayload(fixtureBody, secret, nowSec)

    const wrongSecret = await processStripeWebhook(container, {
      rawBody: fixtureBody,
      signatureHeader: signStripePayload(fixtureBody, "wrong_secret_value", nowSec),
      secret,
      nowSeconds: nowSec,
    })
    expect(wrongSecret.status).toBe(400)

    const tampered = await processStripeWebhook(container, {
      rawBody: fixtureBody.replace("3495", "100"),
      signatureHeader: validSig,
      secret,
      nowSeconds: nowSec,
    })
    expect(tampered.status).toBe(400)

    const stale = await processStripeWebhook(container, {
      rawBody: fixtureBody,
      signatureHeader: validSig,
      secret,
      nowSeconds: nowSec + 1000,
    })
    expect(stale.status).toBe(400)
    expect(rows.size).toBe(0)
  })
})

describe("PayPal webhook handler", () => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  })
  const webhookId = "WH-FIXTURE-PAYPAL-001"
  const transmissionId = "tx-fixture-001"
  const transmissionTime = "2026-12-03T00:00:00Z"
  const fixtureBody = JSON.stringify({
    id: "WH-EVT-PAYPAL-001",
    event_type: "PAYMENT.CAPTURE.COMPLETED",
    resource: { id: "cap_123", amount: { value: "34.95", currency_code: "USD" } },
  })

  function signPayPal(rawBody: string): string {
    const signingStr = buildPayPalSigningString({
      transmissionId,
      transmissionTime,
      webhookId,
      rawBody,
    })
    const signer = createSign("RSA-SHA256")
    signer.update(signingStr, "utf8")
    signer.end()
    return signer.sign(privateKey, "base64")
  }

  it("verifies a signed PayPal fixture once and ignores replays idempotently", async () => {
    const { container, rows } = createMockWebhookContainer()
    const sig = signPayPal(fixtureBody)

    const first = await processPayPalWebhook(container, {
      rawBody: fixtureBody,
      headers: {
        transmissionId,
        transmissionTime,
        transmissionSig: sig,
        certUrl: "https://api.sandbox.paypal.com/v1/notifications/certs/CERT-TEST",
        authAlgo: "SHA256withRSA",
      },
      webhookId,
      certFetcher: async () => publicKey,
    })
    expect(first.status).toBe(200)
    expect(first.body.received).toBe(true)
    expect(first.body.duplicate).toBe(false)
    expect(rows.size).toBe(1)

    const replay = await processPayPalWebhook(container, {
      rawBody: fixtureBody,
      headers: {
        transmissionId,
        transmissionTime,
        transmissionSig: sig,
        certUrl: "https://api.sandbox.paypal.com/v1/notifications/certs/CERT-TEST",
        authAlgo: "SHA256withRSA",
      },
      webhookId,
      certFetcher: async () => publicKey,
    })
    expect(replay.status).toBe(200)
    expect(replay.body.duplicate).toBe(true)
    expect(rows.size).toBe(1)
  })

  it("rejects bad PayPal signatures, tampered bodies, and untrusted cert URLs", async () => {
    const { container, rows } = createMockWebhookContainer()
    const validSig = signPayPal(fixtureBody)

    const badSig = await processPayPalWebhook(container, {
      rawBody: fixtureBody,
      headers: {
        transmissionId,
        transmissionTime,
        transmissionSig: Buffer.from("invalid-signature").toString("base64"),
        certUrl: "https://api.sandbox.paypal.com/v1/notifications/certs/CERT-TEST",
        authAlgo: "SHA256withRSA",
      },
      webhookId,
      certFetcher: async () => publicKey,
    })
    expect(badSig.status).toBe(400)

    const tampered = await processPayPalWebhook(container, {
      rawBody: fixtureBody.replace("34.95", "0.01"),
      headers: {
        transmissionId,
        transmissionTime,
        transmissionSig: validSig,
        certUrl: "https://api.sandbox.paypal.com/v1/notifications/certs/CERT-TEST",
        authAlgo: "SHA256withRSA",
      },
      webhookId,
      certFetcher: async () => publicKey,
    })
    expect(tampered.status).toBe(400)

    const untrustedCert = await processPayPalWebhook(container, {
      rawBody: fixtureBody,
      headers: {
        transmissionId,
        transmissionTime,
        transmissionSig: validSig,
        certUrl: "https://evil.example.com/cert.pem",
        authAlgo: "SHA256withRSA",
      },
      webhookId,
    })
    expect(untrustedCert.status).toBe(400)
    expect(rows.size).toBe(0)
  })
})

describe("Webhook processed-after-handling (claim, complete, release)", () => {
  const secret = "fixture_stripe_signing_secret_value"
  const nowSec = 1790000000
  const failingBody = JSON.stringify({
    id: "evt_fixture_stripe_fail_001",
    type: "payment_intent.succeeded",
    data: { object: { id: "pi_fixture_fail", metadata: { order_id: "order_fixture_fail_001" } } },
  })

  it("does not record an event as processed when handling crashes, so the retry handles it", async () => {
    const { container, rows } = createMockWebhookContainer()
    const sig = signStripePayload(failingBody, secret, nowSec)

    // The mock container cannot resolve the fulfil module, so fulfilment throws mid-handling.
    const first = await processStripeWebhook(container, {
      rawBody: failingBody,
      signatureHeader: sig,
      secret,
      nowSeconds: nowSec,
    })
    expect(first.status).toBe(500)
    expect(first.body.received).toBe(false)
    expect(JSON.stringify(first.body)).not.toContain("Unexpected resolve")
    expect(rows.size).toBe(0)

    // Provider retry with a non-fulfilment event id proves the claim was released and a
    // successful handling then records the event exactly once.
    const okBody = JSON.stringify({ id: "evt_fixture_stripe_fail_001", type: "customer.updated", data: {} })
    const retry = await processStripeWebhook(container, {
      rawBody: okBody,
      signatureHeader: signStripePayload(okBody, secret, nowSec),
      secret,
      nowSeconds: nowSec,
    })
    expect(retry.status).toBe(200)
    expect(retry.body.duplicate).toBe(false)
    expect([...rows.keys()]).toEqual(["stripe:evt_fixture_stripe_fail_001"])
  })

  it("answers 409 to a concurrent duplicate while the first delivery is still in flight", async () => {
    const { container, rows } = createMockWebhookContainer()
    rows.set("stripe:evt_inflight_001:processing", {
      id: "podwhk_claim_inflight",
      dedupe_key: "stripe:evt_inflight_001:processing",
      processed_at: new Date(nowSec * 1000),
    })
    const body = JSON.stringify({ id: "evt_inflight_001", type: "customer.updated", data: {} })
    const res = await processStripeWebhook(container, {
      rawBody: body,
      signatureHeader: signStripePayload(body, secret, nowSec),
      secret,
      nowSeconds: nowSec,
      claimOptions: { nowMs: nowSec * 1000 + 60_000 },
    })
    expect(res.status).toBe(409)
    expect(rows.has("stripe:evt_inflight_001")).toBe(false)
  })

  it("takes over a stale claim left by a crashed process", async () => {
    const { container, rows } = createMockWebhookContainer()
    rows.set("stripe:evt_stale_001:processing", {
      id: "podwhk_claim_stale",
      dedupe_key: "stripe:evt_stale_001:processing",
      processed_at: new Date(nowSec * 1000),
    })
    const body = JSON.stringify({ id: "evt_stale_001", type: "customer.updated", data: {} })
    const res = await processStripeWebhook(container, {
      rawBody: body,
      signatureHeader: signStripePayload(body, secret, nowSec),
      secret,
      nowSeconds: nowSec,
      claimOptions: { nowMs: nowSec * 1000 + 11 * 60_000 },
    })
    expect(res.status).toBe(200)
    expect(res.body.duplicate).toBe(false)
    expect([...rows.keys()]).toEqual(["stripe:evt_stale_001"])
  })
})
