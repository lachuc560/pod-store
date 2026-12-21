import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"

export const UPLOAD_OWNER_COOKIE = "pod_upload_owner"
export const UPLOAD_OWNER_HEADER = "x-pod-upload-owner"
export const SIGNED_URL_TTL_MS = 10 * 60 * 1000
export const MAX_CONCURRENT_DECODES = 4
export const MAX_CONCURRENT_UPLOADS_PER_IP = 2
export const MAX_UPLOADS_PER_OWNER_PER_HOUR = 20
export const ABANDONED_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000 // 24 hours

export type UploadPurpose = "personalisation" | "review" | "support"
const ALLOWED_PURPOSES = new Set<UploadPurpose>(["personalisation", "review", "support"])

const OWNER_TOKEN_RE = /^[a-f0-9]{32,128}$/
const SUBMISSION_KEY_RE = /^[a-zA-Z0-9_-]{16,128}$/

export function isValidUploadPurpose(raw: unknown): raw is UploadPurpose {
  return typeof raw === "string" && ALLOWED_PURPOSES.has(raw.trim().toLowerCase() as UploadPurpose)
}

export function normalizeUploadPurpose(raw: unknown): UploadPurpose | null {
  if (raw === undefined || raw === null || raw === "") return "personalisation"
  if (typeof raw !== "string") return null
  const v = raw.trim().toLowerCase()
  return ALLOWED_PURPOSES.has(v as UploadPurpose) ? (v as UploadPurpose) : null
}

export function isValidSubmissionKey(raw: unknown): raw is string {
  return typeof raw === "string" && SUBMISSION_KEY_RE.test(raw.trim())
}

export function isValidOwnerToken(raw: unknown): raw is string {
  return typeof raw === "string" && OWNER_TOKEN_RE.test(raw.trim())
}

export function generateOwnerToken(): string {
  return randomBytes(32).toString("hex")
}

export type DetectedImageFormat = "jpeg" | "png" | "webp" | "heif"

/**
 * Inspect actual binary magic bytes rather than trusting declared MIME type or file extension.
 */
export function detectImageMagicBytes(buffer: Buffer): DetectedImageFormat | null {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "jpeg"
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return "png"
  }

  // WebP: "RIFF" <4 bytes> "WEBP"
  if (
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return "webp"
  }

  // HEIC / HEIF ISO Base Media File Format: bytes 4..7 == "ftyp" + known brand
  if (
    buffer[4] === 0x66 &&
    buffer[5] === 0x74 &&
    buffer[6] === 0x79 &&
    buffer[7] === 0x70
  ) {
    const brand = buffer.subarray(8, 12).toString("ascii")
    if (
      brand === "heic" ||
      brand === "heix" ||
      brand === "hevc" ||
      brand === "hevx" ||
      brand === "mif1" ||
      brand === "msf1"
    ) {
      return "heif"
    }
  }

  return null
}

export function getUploadSigningSecret(
  env: Record<string, string | undefined> = process.env
): string {
  const secret = (
    env.ASSET_SIGNING_SECRET ||
    env.UPLOAD_SIGNING_SECRET ||
    env.COOKIE_SECRET ||
    ""
  ).trim()
  if (!secret) {
    throw new Error(
      "Missing ASSET_SIGNING_SECRET, UPLOAD_SIGNING_SECRET, or COOKIE_SECRET environment variable."
    )
  }
  return secret
}

export function signUploadUrl(
  uploadId: string,
  nowMs = Date.now(),
  ttlMs = SIGNED_URL_TTL_MS,
  env: Record<string, string | undefined> = process.env
): { exp: number; sig: string; query: string } {
  const exp = Math.floor((nowMs + ttlMs) / 1000)
  const secret = getUploadSigningSecret(env)
  const sig = createHmac("sha256", secret).update(`${uploadId}:${exp}`).digest("hex")
  return {
    exp,
    sig,
    query: `exp=${exp}&sig=${sig}`,
  }
}

export function verifyUploadSignature(
  uploadId: string,
  expRaw: string | undefined,
  sigRaw: string | undefined,
  nowMs = Date.now(),
  env: Record<string, string | undefined> = process.env
): boolean {
  if (!uploadId || !expRaw || !sigRaw) return false
  if (!/^\d{10,13}$/.test(expRaw) || !/^[a-f0-9]{64}$/.test(sigRaw)) return false
  const expSec = Number(expRaw)
  if (!Number.isFinite(expSec) || expSec * 1000 < nowMs) return false

  let primarySecret: string
  try {
    primarySecret = getUploadSigningSecret(env)
  } catch {
    return false
  }
  const secrets = [primarySecret]
  const prev = (env.ASSET_SIGNING_SECRET_PREVIOUS || "").trim()
  if (prev && !secrets.includes(prev)) secrets.push(prev)

  const a = Buffer.from(sigRaw, "hex")
  for (const secret of secrets) {
    const expected = createHmac("sha256", secret).update(`${uploadId}:${expSec}`).digest("hex")
    const b = Buffer.from(expected, "hex")
    if (a.length === b.length && timingSafeEqual(a, b)) {
      return true
    }
  }
  return false
}

export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = Object.create(null)
  if (!header) return out
  for (const part of header.split(";")) {
    const idx = part.indexOf("=")
    if (idx <= 0) continue
    const k = part.slice(0, idx).trim()
    const v = part.slice(idx + 1).trim()
    if (k && k !== "__proto__" && k !== "constructor" && k !== "prototype") {
      try {
        out[k] = decodeURIComponent(v)
      } catch {
        out[k] = v
      }
    }
  }
  return out
}

export function extractOwnerTokenFromHeaders(
  headers: Record<string, string | string[] | undefined> | undefined
): string | null {
  if (!headers) return null
  const rawHeader = headers[UPLOAD_OWNER_HEADER]
  const headerVal = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader
  if (isValidOwnerToken(headerVal)) {
    return headerVal.trim()
  }
  const rawCookie = headers.cookie
  const cookieHeader = Array.isArray(rawCookie) ? rawCookie.join("; ") : rawCookie
  const parsed = parseCookieHeader(cookieHeader)
  const cookieVal = parsed[UPLOAD_OWNER_COOKIE]
  if (isValidOwnerToken(cookieVal)) {
    return cookieVal.trim()
  }
  return null
}

export function isSecureRequest(headers: Record<string, string | string[] | undefined>): boolean {
  const rawHost = headers.host
  const host = (Array.isArray(rawHost) ? rawHost[0] : rawHost || "").toLowerCase()
  const isLocal =
    host.startsWith("localhost") ||
    host.startsWith("127.0.0.1") ||
    host.startsWith("[::1]")
  return !isLocal
}

export function buildOwnerCookieHeader(token: string, secure: boolean): string {
  const parts = [
    `${UPLOAD_OWNER_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${60 * 60 * 24 * 30}`,
  ]
  if (secure) parts.push("Secure")
  return parts.join("; ")
}

// Bounded global concurrency limiter (at most 4 image decodes in flight)
let activeDecodes = 0
// Bounded per-address concurrency limiter (at most 2 concurrent uploads per IP address)
const activeUploadsByIp = new Map<string, number>()

export class DecodeCapacityError extends Error {
  readonly status = 429
  constructor(message = "Image processing is busy. Please try again in a moment.") {
    super(message)
  }
}

export async function withDecodeSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeDecodes >= MAX_CONCURRENT_DECODES) {
    throw new DecodeCapacityError()
  }
  activeDecodes += 1
  try {
    return await fn()
  } finally {
    activeDecodes = Math.max(0, activeDecodes - 1)
  }
}

export async function withAddressUploadSlot<T>(
  ipAddress: string,
  fn: () => Promise<T>
): Promise<T> {
  const key = ipAddress || "unknown"
  const cur = activeUploadsByIp.get(key) ?? 0
  if (cur >= MAX_CONCURRENT_UPLOADS_PER_IP) {
    throw new DecodeCapacityError("Too many uploads in progress from your address. Please wait.")
  }
  activeUploadsByIp.set(key, cur + 1)
  try {
    return await fn()
  } finally {
    const next = (activeUploadsByIp.get(key) ?? 1) - 1
    if (next <= 0) {
      activeUploadsByIp.delete(key)
    } else {
      activeUploadsByIp.set(key, next)
    }
  }
}

export function getActiveDecodeCount(): number {
  return activeDecodes
}

// In-memory sliding window per owner token (supplements DB count check)
const uploadWindowByOwner = new Map<string, number[]>()

export function checkAndRecordOwnerRateLimit(
  ownerToken: string,
  dbRecentCount = 0,
  nowMs = Date.now()
): boolean {
  const cutoff = nowMs - 60 * 60 * 1000
  const recent = (uploadWindowByOwner.get(ownerToken) || []).filter((ts) => ts > cutoff)
  const effectiveCount = Math.max(recent.length, dbRecentCount)
  if (effectiveCount >= MAX_UPLOADS_PER_OWNER_PER_HOUR) {
    uploadWindowByOwner.set(ownerToken, recent)
    return false
  }
  recent.push(nowMs)
  uploadWindowByOwner.set(ownerToken, recent)
  return true
}

export function resetUploadRateLimitForTests(): void {
  uploadWindowByOwner.clear()
  activeUploadsByIp.clear()
}
