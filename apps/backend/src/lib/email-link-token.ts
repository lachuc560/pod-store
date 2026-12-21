import { createHmac, timingSafeEqual } from "node:crypto"

/**
 * Signed, expiring links in marketing email: `v1.<id>.<exp seconds>.<hmac>`.
 * The purpose is part of the signed value, so an unsubscribe link can never be used as a
 * cart link or the reverse. The id is an opaque row id, never an email or a cart id.
 * The key is derived from COOKIE_SECRET, which production start-up already requires to be
 * strong. There is no fallback: without it, signing throws and verification fails.
 */
export type EmailLinkPurpose = "unsubscribe" | "cart-recovery"

const TOKEN_RE = /^v1\.([a-zA-Z0-9_]{6,80})\.(\d{9,12})\.([a-f0-9]{64})$/
export const UNSUBSCRIBE_LINK_TTL_MS = 2 * 365 * 24 * 60 * 60 * 1000

function signature(
  purpose: EmailLinkPurpose,
  id: string,
  expSec: number,
  env: Record<string, string | undefined>
): string {
  const secret = env.COOKIE_SECRET?.trim()
  if (!secret) throw new Error("Missing COOKIE_SECRET for signed email links.")
  const key = createHmac("sha256", secret).update("pod-email-link-v1", "utf8").digest()
  return createHmac("sha256", key).update(`v1|${purpose}|${id}|${expSec}`, "utf8").digest("hex")
}

export function signEmailLink(
  purpose: EmailLinkPurpose,
  id: string,
  options: { ttlMs: number; nowMs?: number; env?: Record<string, string | undefined> }
): string {
  const expSec = Math.floor(((options.nowMs ?? Date.now()) + options.ttlMs) / 1000)
  const token = `v1.${id}.${expSec}.${signature(purpose, id, expSec, options.env ?? process.env)}`
  if (!TOKEN_RE.test(token)) throw new Error("Email link id has an unsupported format.")
  return token
}

export type VerifyEmailLinkResult =
  | { ok: true; id: string }
  | { ok: false; reason: "invalid" | "expired" }

export function verifyEmailLink(
  purpose: EmailLinkPurpose,
  token: unknown,
  options: { nowMs?: number; env?: Record<string, string | undefined> } = {}
): VerifyEmailLinkResult {
  if (typeof token !== "string") return { ok: false, reason: "invalid" }
  const m = TOKEN_RE.exec(token.trim())
  if (!m) return { ok: false, reason: "invalid" }
  const expSec = Number(m[2])
  let expected: string
  try {
    expected = signature(purpose, m[1], expSec, options.env ?? process.env)
  } catch {
    return { ok: false, reason: "invalid" }
  }
  if (!timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(m[3], "hex"))) {
    return { ok: false, reason: "invalid" }
  }
  if (expSec * 1000 < (options.nowMs ?? Date.now())) return { ok: false, reason: "expired" }
  return { ok: true, id: m[1] }
}
