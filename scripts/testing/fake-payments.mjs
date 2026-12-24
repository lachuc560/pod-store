#!/usr/bin/env node
/**
 * Local stand-in for the PayPal and Stripe HTTP APIs, used only by scripts/test-payments.sh.
 * It keeps real state (an order must be approved before it can be captured, a card must be
 * confirmed before its payment can be captured) so tests fail when our code skips a step.
 * Listens on loopback only.
 */
import { createHmac, createSign, generateKeyPairSync, randomBytes } from "node:crypto"
import { createServer } from "node:http"

const PORT = Number(process.env.FAKE_PAYMENTS_PORT || 59190)
const BACKEND = process.env.FAKE_PAYMENTS_BACKEND || "http://localhost:59110"
const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || ""
const PAYPAL_WEBHOOK_ID = process.env.PAYPAL_WEBHOOK_ID || ""
const SELF = `http://localhost:${PORT}`

const { publicKey: PAYPAL_PUBLIC_PEM, privateKey: PAYPAL_PRIVATE_PEM } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
})

const paypalOrders = new Map()
const intents = new Map()
const log = []
const replays = new Map()
const flags = {
  paypalDecline: false,
  paypalPending: false,
  paypalLoseCapture: false,
  paypalReadsFail: 0,
  stripeCaptureFailures: 0,
}

const id = (prefix) => `${prefix}${randomBytes(8).toString("hex").toUpperCase()}`

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json", ...headers })
  res.end(typeof body === "string" ? body : JSON.stringify(body))
}

async function readBody(req) {
  const chunks = []
  for await (const c of req) chunks.push(c)
  return Buffer.concat(chunks).toString("utf8")
}

/** Stripe sends nested form fields: metadata[session_id]=x */
function parseForm(text) {
  const out = {}
  for (const [key, value] of new URLSearchParams(text)) {
    const path = key.replace(/\]/g, "").split("[")
    let node = out
    while (path.length > 1) node = node[path.shift()] ??= {}
    node[path[0]] = value
  }
  return out
}

const stripeError = (res, status, code, message, extra = {}) =>
  send(res, status, { error: { type: status === 402 ? "card_error" : "invalid_request_error", code, message, ...extra } })

const paypalError = (res, status, issue) =>
  send(res, status, { name: "UNPROCESSABLE_ENTITY", debug_id: id("dbg"), details: [{ issue }] })

function findCapture(captureId) {
  for (const o of paypalOrders.values()) {
    const c = o.purchase_units[0].payments?.captures?.find((x) => x.id === captureId)
    if (c) return c
  }
  return null
}

async function paypal(req, res, url, raw) {
  const path = url.pathname
  if (req.method === "GET" && path === "/v1/notifications/certs/FAKE-PAYPAL-CERT") {
    res.writeHead(200, { "Content-Type": "application/x-pem-file" })
    return res.end(PAYPAL_PUBLIC_PEM)
  }
  if (path === "/v1/oauth2/token") return send(res, 200, { access_token: "fake-token", expires_in: 3600 })
  if (req.headers.authorization !== "Bearer fake-token") return send(res, 401, { name: "AUTHENTICATION_FAILURE" })
  const body = raw ? JSON.parse(raw) : {}
  const requestId = req.headers["paypal-request-id"]
  if (requestId && replays.has(requestId)) return send(res, 200, replays.get(requestId))
  const done = (status, payload) => {
    if (requestId) replays.set(requestId, payload)
    return send(res, status, payload)
  }

  if (req.method === "POST" && path === "/v2/checkout/orders") {
    if (body.intent !== "CAPTURE") return paypalError(res, 422, "UNSUPPORTED_INTENT")
    const order = {
      id: id("PP"),
      status: "PAYER_ACTION_REQUIRED",
      purchase_units: [{ reference_id: "default", ...body.purchase_units[0] }],
      _ctx: body.payment_source.paypal.experience_context,
    }
    order.links = [{ rel: "payer-action", href: `${SELF}/paypal/approve?token=${order.id}` }]
    paypalOrders.set(order.id, order)
    return done(201, order)
  }
  let m = path.match(/^\/v2\/checkout\/orders\/([^/]+)(\/capture)?$/)
  if (m) {
    const order = paypalOrders.get(m[1])
    if (!order) return paypalError(res, 404, "INVALID_RESOURCE_ID")
    if (req.method === "GET") {
      if (flags.paypalReadsFail > 0) {
        flags.paypalReadsFail -= 1
        return send(res, 503, { name: "SERVICE_UNAVAILABLE" })
      }
      return send(res, 200, order)
    }
    if (req.method === "PATCH") {
      order.purchase_units[0].amount = body[0].value
      res.writeHead(204)
      return res.end()
    }
    if (m[2]) {
      if (order.status === "COMPLETED") return paypalError(res, 422, "ORDER_ALREADY_CAPTURED")
      if (order.status !== "APPROVED") return paypalError(res, 422, "ORDER_NOT_APPROVED")
      if (flags.paypalDecline) {
        flags.paypalDecline = false
        order.status = "PAYER_ACTION_REQUIRED"
        return paypalError(res, 422, "INSTRUMENT_DECLINED")
      }
      const unit = order.purchase_units[0]
      const captureStatus = flags.paypalPending ? "PENDING" : "COMPLETED"
      if (flags.paypalPending) flags.paypalPending = false
      unit.payments = {
        captures: [
          {
            id: id("CAP"),
            status: captureStatus,
            ...(captureStatus === "PENDING" ? { status_details: { reason: "PENDING_REVIEW" } } : {}),
            amount: unit.amount,
            custom_id: unit.custom_id,
            refunds: [],
          },
        ],
      }
      order.status = "COMPLETED"
      log.push({ kind: "paypal.capture", order: order.id, amount: unit.amount.value })
      if (flags.paypalLoseCapture) {
        flags.paypalLoseCapture = false
        flags.paypalReadsFail = 1
        return send(res, 504, { name: "GATEWAY_TIMEOUT" })
      }
      return done(201, order)
    }
  }
  m = path.match(/^\/v2\/payments\/captures\/([^/]+)(\/refund)?$/)
  if (m) {
    const capture = findCapture(m[1])
    if (!capture) return paypalError(res, 404, "INVALID_RESOURCE_ID")
    if (!m[2]) return send(res, 200, capture)
    const refunded = capture.refunds.reduce((s, r) => s + Number(r), 0)
    const value = Number(body.amount?.value ?? Number(capture.amount.value) - refunded)
    if (refunded + value > Number(capture.amount.value) + 0.001) {
      return paypalError(res, 422, "CAPTURE_FULLY_REFUNDED")
    }
    capture.refunds.push(value.toFixed(2))
    log.push({ kind: "paypal.refund", capture: capture.id, amount: value.toFixed(2) })
    return done(201, { id: id("REF"), status: "COMPLETED" })
  }
  return send(res, 404, { name: "NOT_FOUND" })
}

async function stripe(req, res, url, raw) {
  const path = url.pathname
  const form = parseForm(raw)
  const idem = req.headers["idempotency-key"]
  if (req.method === "POST" && path === "/v1/payment_intents") {
    if (idem && replays.has(`s:${idem}`)) return send(res, 200, intents.get(replays.get(`s:${idem}`)))
    const pi = {
      id: `pi_${randomBytes(12).toString("hex")}`,
      object: "payment_intent",
      status: "requires_payment_method",
      amount: Number(form.amount),
      amount_capturable: 0,
      amount_received: 0,
      currency: form.currency,
      capture_method: form.capture_method,
      automatic_payment_methods: form.automatic_payment_methods ?? null,
      metadata: form.metadata ?? {},
      payment_method: null,
    }
    pi.client_secret = `${pi.id}_secret_${randomBytes(8).toString("hex")}`
    intents.set(pi.id, pi)
    if (idem) replays.set(`s:${idem}`, pi.id)
    return send(res, 200, pi)
  }
  const m = path.match(/^\/v1\/payment_intents\/([^/]+)(?:\/(\w+))?$/)
  if (m) {
    const pi = intents.get(m[1])
    if (!pi) return stripeError(res, 404, "resource_missing", "No such payment_intent")
    const action = m[2]
    if (!action) {
      if (req.method === "POST" && form.amount) pi.amount = Number(form.amount)
      return send(res, 200, pi)
    }
    if (action === "confirm") {
      if (pi.status !== "requires_payment_method") {
        return stripeError(res, 400, "payment_intent_unexpected_state", "Already confirmed")
      }
      if (form.card === "declined") {
        return stripeError(res, 402, "card_declined", "Your card was declined.", { payment_intent: pi })
      }
      pi.payment_method = "pm_card_visa"
      if (pi.capture_method === "manual") {
        pi.status = "requires_capture"
        pi.amount_capturable = pi.amount
      } else {
        pi.status = "succeeded"
        pi.amount_received = pi.amount
      }
      log.push({ kind: `stripe.${pi.status}`, intent: pi.id, amount: pi.amount })
      return send(res, 200, pi)
    }
    if (action === "capture") {
      if (flags.stripeCaptureFailures > 0) {
        flags.stripeCaptureFailures -= 1
        return stripeError(res, 400, "api_test_failure", "Capture failed on purpose")
      }
      if (pi.status !== "requires_capture") {
        return stripeError(res, 400, "payment_intent_unexpected_state", `Status is ${pi.status}`, { payment_intent: pi })
      }
      pi.status = "succeeded"
      pi.amount_received = pi.amount
      pi.amount_capturable = 0
      log.push({ kind: "stripe.capture", intent: pi.id, amount: pi.amount })
      return send(res, 200, pi)
    }
    if (action === "cancel") {
      if (pi.status === "succeeded" || pi.status === "canceled") {
        return stripeError(res, 400, "payment_intent_unexpected_state", `Status is ${pi.status}`, { payment_intent: pi })
      }
      if (pi.status === "requires_capture") log.push({ kind: "stripe.release", intent: pi.id })
      pi.status = "canceled"
      pi.amount_capturable = 0
      return send(res, 200, pi)
    }
  }
  if (req.method === "POST" && path === "/v1/refunds") {
    const pi = intents.get(form.payment_intent)
    if (!pi || pi.status !== "succeeded") return stripeError(res, 400, "charge_not_captured", "Nothing to refund")
    log.push({ kind: "stripe.refund", intent: pi.id, amount: Number(form.amount) })
    return send(res, 200, { id: id("re_"), object: "refund", status: "succeeded" })
  }
  if (path.startsWith("/v1/customers")) return send(res, 200, { id: id("cus_"), object: "customer" })
  return stripeError(res, 404, "not_found", path)
}

/** Standard IEEE 802.3 CRC32 used by PayPal webhook transmission signing. */
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let j = 0; j < 8; j++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[i] = c >>> 0
  }
  return table
})()

function crc32Unsigned(data) {
  const buf = Buffer.from(data, "utf8")
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i++) crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

/** Delivers an RSA-SHA256 signed PayPal webhook, the way PayPal does. */
async function deliverPayPalWebhook(eventType, capture) {
  const body = JSON.stringify({
    id: id("WH-EVT-"),
    event_type: eventType,
    resource: {
      id: capture.id,
      status: capture.status,
      amount: capture.amount,
      custom_id: capture.custom_id,
    },
  })
  const transmissionId = id("tx-")
  const transmissionTime = new Date().toISOString()
  const signingStr = `${transmissionId}|${transmissionTime}|${PAYPAL_WEBHOOK_ID}|${crc32Unsigned(body)}`
  const signer = createSign("RSA-SHA256")
  signer.update(signingStr, "utf8")
  signer.end()
  const sig = signer.sign(PAYPAL_PRIVATE_PEM, "base64")
  const r = await fetch(`${BACKEND}/webhooks/paypal`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "paypal-transmission-id": transmissionId,
      "paypal-transmission-time": transmissionTime,
      "paypal-transmission-sig": sig,
      "paypal-cert-url": "https://api.sandbox.paypal.com/v1/notifications/certs/FAKE-PAYPAL-CERT",
      "paypal-auth-algo": "SHA256withRSA",
    },
    body,
  })
  return { status: r.status, body: await r.json().catch(() => null) }
}

/** Delivers a correctly signed Stripe webhook, the way Stripe would. */
async function deliverStripeWebhook(type, pi) {
  const body = JSON.stringify({ id: id("evt_"), type, data: { object: pi } })
  const t = Math.floor(Date.now() / 1000)
  const sig = createHmac("sha256", STRIPE_WEBHOOK_SECRET).update(`${t}.${body}`).digest("hex")
  const r = await fetch(`${BACKEND}/webhooks/stripe`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Stripe-Signature": `t=${t},v1=${sig}` },
    body,
  })
  return { status: r.status, body: await r.json().catch(() => null) }
}

createServer(async (req, res) => {
  const url = new URL(req.url, SELF)
  try {
    const raw = await readBody(req)
    if (url.pathname === "/health") return send(res, 200, { ok: true })
    if (url.pathname === "/__test/log") return send(res, 200, { log })
    if (url.pathname === "/__test/flags") {
      Object.assign(flags, JSON.parse(raw || "{}"))
      return send(res, 200, flags)
    }
    if (url.pathname === "/__test/stripe/webhook") {
      const { type, intent } = JSON.parse(raw)
      return send(res, 200, await deliverStripeWebhook(type, intents.get(intent)))
    }
    if (url.pathname === "/__test/paypal/settle") {
      const { capture: captureId, status } = JSON.parse(raw)
      const cap = findCapture(captureId)
      if (!cap) return send(res, 404, { error: "Capture not found" })
      cap.status = status
      delete cap.status_details
      const eventType = status === "COMPLETED" ? "PAYMENT.CAPTURE.COMPLETED" : "PAYMENT.CAPTURE.DENIED"
      return send(res, 200, await deliverPayPalWebhook(eventType, cap))
    }
    if (url.pathname === "/paypal/approve") {
      const order = paypalOrders.get(url.searchParams.get("token"))
      return send(
        res,
        200,
        `<!doctype html><title>Fake PayPal</title><h1>Pay ${order.purchase_units[0].amount.value}</h1>
         <a id="approve" href="/paypal/decide?ok=1&token=${order.id}">Approve</a>
         <a id="cancel" href="/paypal/decide?ok=0&token=${order.id}">Cancel</a>`,
        { "Content-Type": "text/html" }
      )
    }
    if (url.pathname === "/paypal/decide") {
      const order = paypalOrders.get(url.searchParams.get("token"))
      const ok = url.searchParams.get("ok") === "1"
      if (ok) order.status = "APPROVED"
      const back = new URL(ok ? order._ctx.return_url : order._ctx.cancel_url)
      back.searchParams.set("token", order.id)
      res.writeHead(302, { Location: back.toString() })
      return res.end()
    }
    if (req.headers["x-fake-stripe"] || url.pathname.startsWith("/v1/payment_intents") || url.pathname.startsWith("/v1/refunds") || url.pathname.startsWith("/v1/customers")) {
      return await stripe(req, res, url, raw)
    }
    return await paypal(req, res, url, raw)
  } catch (err) {
    return send(res, 500, { error: String(err) })
  }
}).listen(PORT, "127.0.0.1", () => console.log(`fake payments on ${SELF}`))
