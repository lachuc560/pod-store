import { createHash, createHmac, timingSafeEqual } from "node:crypto"

export interface ReviewTokenPayload {
  invite_id: string
  order_id: string
  order_line_id: string
  product_id: string
  product_handle: string
  exp: number
}

const DEFAULT_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60 // 30 days

function getReviewSigningSecret(env: Record<string, string | undefined> = process.env): string {
  const secret = env.REVIEW_TOKEN_SECRET?.trim() || env.JWT_SECRET?.trim()
  if (!secret) {
    throw new Error("Missing REVIEW_TOKEN_SECRET or JWT_SECRET for signed review links.")
  }
  return secret
}

export function hashReviewToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex")
}

export function signReviewToken(
  input: Omit<ReviewTokenPayload, "exp"> & { ttlSeconds?: number; nowMs?: number; exp?: number },
  env: Record<string, string | undefined> = process.env
): { token: string; tokenHash: string; expiresAt: Date } {
  const secret = getReviewSigningSecret(env)
  const nowMs = input.nowMs ?? Date.now()
  const ttlSeconds =
    typeof input.ttlSeconds === "number" && input.ttlSeconds > 0
      ? Math.floor(input.ttlSeconds)
      : DEFAULT_TOKEN_TTL_SECONDS
  const exp =
    typeof input.exp === "number" && Number.isFinite(input.exp) && input.exp > 0
      ? Math.floor(input.exp)
      : Math.floor(nowMs / 1000) + ttlSeconds

  const payload: ReviewTokenPayload = {
    invite_id: input.invite_id,
    order_id: input.order_id,
    order_line_id: input.order_line_id,
    product_id: input.product_id,
    product_handle: input.product_handle,
    exp,
  }

  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")
  const sig = createHmac("sha256", secret).update(encoded, "utf8").digest("base64url")
  const token = `${encoded}.${sig}`

  return {
    token,
    tokenHash: hashReviewToken(token),
    expiresAt: new Date(exp * 1000),
  }
}

export type VerifyReviewTokenResult =
  | { ok: true; payload: ReviewTokenPayload; tokenHash: string }
  | { ok: false; reason: "malformed" | "invalid_signature" | "expired" }

export function verifyReviewToken(
  token: string,
  options: { nowMs?: number; env?: Record<string, string | undefined> } = {}
): VerifyReviewTokenResult {
  const trimmed = typeof token === "string" ? token.trim() : ""
  const dotIdx = trimmed.indexOf(".")
  if (dotIdx <= 0 || dotIdx !== trimmed.lastIndexOf(".")) {
    return { ok: false, reason: "malformed" }
  }

  const encoded = trimmed.slice(0, dotIdx)
  const providedSig = trimmed.slice(dotIdx + 1)
  if (!encoded || !providedSig) {
    return { ok: false, reason: "malformed" }
  }

  const secret = getReviewSigningSecret(options.env ?? process.env)
  const expectedSig = createHmac("sha256", secret).update(encoded, "utf8").digest("base64url")

  const a = Buffer.from(providedSig, "utf8")
  const b = Buffer.from(expectedSig, "utf8")
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: "invalid_signature" }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"))
  } catch {
    return { ok: false, reason: "malformed" }
  }

  if (!parsed || typeof parsed !== "object") {
    return { ok: false, reason: "malformed" }
  }

  const p = parsed as Partial<ReviewTokenPayload>
  if (
    typeof p.invite_id !== "string" ||
    !p.invite_id ||
    typeof p.order_id !== "string" ||
    !p.order_id ||
    typeof p.order_line_id !== "string" ||
    !p.order_line_id ||
    typeof p.product_id !== "string" ||
    !p.product_id ||
    typeof p.product_handle !== "string" ||
    !p.product_handle ||
    typeof p.exp !== "number" ||
    !Number.isFinite(p.exp)
  ) {
    return { ok: false, reason: "malformed" }
  }

  const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000)
  if (nowSec > p.exp) {
    return { ok: false, reason: "expired" }
  }

  return {
    ok: true,
    payload: {
      invite_id: p.invite_id,
      order_id: p.order_id,
      order_line_id: p.order_line_id,
      product_id: p.product_id,
      product_handle: p.product_handle,
      exp: p.exp,
    },
    tokenHash: hashReviewToken(trimmed),
  }
}
