import { createHmac, createVerify, timingSafeEqual } from "node:crypto"

export interface WebhookVerifyResult {
  valid: boolean
  reason?: string
}

const DEFAULT_STRIPE_TOLERANCE_SECONDS = 300

/**
 * Computes a Stripe-Signature header value (`t=<ts>,v1=<hex>`) for signing test fixtures.
 */
export function signStripePayload(
  rawBody: string | Buffer,
  secret: string,
  timestampSeconds = Math.floor(Date.now() / 1000)
): string {
  const payload = Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : rawBody
  const signedPayload = `${timestampSeconds}.${payload}`
  const sig = createHmac("sha256", secret).update(signedPayload, "utf8").digest("hex")
  return `t=${timestampSeconds},v1=${sig}`
}

/**
 * Verifies a Stripe webhook `Stripe-Signature` header using HMAC-SHA256
 * with timestamp tolerance and constant-time comparison.
 */
export function verifyStripeWebhookSignature(params: {
  rawBody: string | Buffer
  signatureHeader: string | undefined
  secret: string | undefined
  nowSeconds?: number
  toleranceSeconds?: number
}): WebhookVerifyResult {
  const secret = params.secret?.trim()
  if (!secret) {
    return { valid: false, reason: "Stripe webhook secret is not configured." }
  }
  const header = params.signatureHeader?.trim()
  if (!header) {
    return { valid: false, reason: "Missing stripe-signature header." }
  }

  let timestamp: number | null = null
  const signatures: string[] = []

  for (const part of header.split(",")) {
    const eq = part.indexOf("=")
    if (eq === -1) continue
    const k = part.slice(0, eq).trim()
    const v = part.slice(eq + 1).trim()
    if (k === "t") {
      const parsed = Number.parseInt(v, 10)
      if (Number.isFinite(parsed)) timestamp = parsed
    } else if (k === "v1" && /^[a-f0-9]{64}$/i.test(v)) {
      signatures.push(v.toLowerCase())
    }
  }

  if (timestamp === null || signatures.length === 0) {
    return { valid: false, reason: "Malformed stripe-signature header." }
  }

  const now = params.nowSeconds ?? Math.floor(Date.now() / 1000)
  const tolerance = params.toleranceSeconds ?? DEFAULT_STRIPE_TOLERANCE_SECONDS
  if (Math.abs(now - timestamp) > tolerance) {
    return { valid: false, reason: "Stripe webhook timestamp outside tolerance." }
  }

  const bodyStr = Buffer.isBuffer(params.rawBody) ? params.rawBody.toString("utf8") : params.rawBody
  const expectedHex = createHmac("sha256", secret)
    .update(`${timestamp}.${bodyStr}`, "utf8")
    .digest("hex")
  const expectedBuf = Buffer.from(expectedHex, "hex")

  for (const candidate of signatures) {
    const candBuf = Buffer.from(candidate, "hex")
    if (candBuf.length === expectedBuf.length && timingSafeEqual(candBuf, expectedBuf)) {
      return { valid: true }
    }
  }

  return { valid: false, reason: "Stripe webhook signature mismatch." }
}

// Standard IEEE 802.3 CRC32 used by PayPal webhook transmission signing
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let j = 0; j < 8; j++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[i] = c >>> 0
  }
  return table
})()

export function crc32Unsigned(data: Buffer | string): number {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8")
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

export interface PayPalSignatureHeaders {
  transmissionId?: string
  transmissionTime?: string
  transmissionSig?: string
  certUrl?: string
  authAlgo?: string
}

export function buildPayPalSigningString(params: {
  transmissionId: string
  transmissionTime: string
  webhookId: string
  rawBody: string | Buffer
}): string {
  const crc = crc32Unsigned(params.rawBody)
  return `${params.transmissionId}|${params.transmissionTime}|${params.webhookId}|${crc}`
}

export function isAllowedPayPalCertUrl(certUrl: string): boolean {
  try {
    const parsed = new URL(certUrl)
    if (parsed.protocol !== "https:") return false
    const host = parsed.hostname.toLowerCase()
    return host === "api.paypal.com" || host === "api.sandbox.paypal.com" || host === "api-m.paypal.com" || host === "api-m.sandbox.paypal.com"
  } catch {
    return false
  }
}

export type PayPalCertFetcher = (certUrl: string) => Promise<string>

const defaultCertFetcher: PayPalCertFetcher = async (certUrl: string) => {
  if (!isAllowedPayPalCertUrl(certUrl)) {
    throw new Error("Untrusted PayPal certificate URL.")
  }
  const res = await fetch(certUrl)
  if (!res.ok) {
    throw new Error(`Could not fetch PayPal certificate (${res.status}).`)
  }
  return res.text()
}

/**
 * Verifies a PayPal webhook transmission signature using PayPal's exact
 * `transmissionId|transmissionTime|webhookId|crc32(rawBody)` RSA-SHA256 spec.
 * In unit tests, a custom `certFetcher` or `publicKeyPem` can be injected to verify
 * signed fixtures without outbound network calls.
 */
export async function verifyPayPalWebhookSignature(params: {
  rawBody: string | Buffer
  headers: PayPalSignatureHeaders
  webhookId: string | undefined
  publicKeyPem?: string
  certFetcher?: PayPalCertFetcher
}): Promise<WebhookVerifyResult> {
  const webhookId = params.webhookId?.trim()
  if (!webhookId) {
    return { valid: false, reason: "PayPal webhook ID is not configured." }
  }

  const { transmissionId, transmissionTime, transmissionSig, certUrl, authAlgo } = params.headers
  if (!transmissionId || !transmissionTime || !transmissionSig) {
    return { valid: false, reason: "Missing required PayPal signature headers." }
  }

  const normalizedAlgo = (authAlgo || "SHA256withRSA").toUpperCase()
  if (normalizedAlgo !== "SHA256WITHRSA") {
    return { valid: false, reason: `Unsupported PayPal auth algorithm: ${authAlgo}` }
  }

  let pem = params.publicKeyPem?.trim() || ""
  if (!pem) {
    if (!certUrl || !isAllowedPayPalCertUrl(certUrl)) {
      return { valid: false, reason: "Missing or untrusted PayPal certificate URL." }
    }
    try {
      const fetcher = params.certFetcher ?? defaultCertFetcher
      pem = await fetcher(certUrl)
    } catch {
      return { valid: false, reason: "Could not retrieve PayPal verification certificate." }
    }
  }

  try {
    const expected = buildPayPalSigningString({
      transmissionId,
      transmissionTime,
      webhookId,
      rawBody: params.rawBody,
    })
    const verifier = createVerify("RSA-SHA256")
    verifier.update(expected, "utf8")
    verifier.end()
    const ok = verifier.verify(pem, Buffer.from(transmissionSig, "base64"))
    return ok ? { valid: true } : { valid: false, reason: "PayPal webhook signature mismatch." }
  } catch {
    return { valid: false, reason: "Invalid PayPal webhook signature or key." }
  }
}
