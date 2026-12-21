import { createHmac } from "node:crypto"
import { isIP } from "node:net"
import { isPlainObject } from "@pod-store/personalizer"
import { NextResponse } from "next/server"

export const MAX_STOREFRONT_JSON_BYTES = 2 * 1024 * 1024 // 2 MB, matches backend MAX_JSON_REQUEST_BYTES
export const BFF_AUTH_HEADER = "x-bff-auth"
export const BFF_AUTH_TTL_SECONDS = 60

export const DEFAULT_TRUSTED_PROXY_CIDRS = [
  "127.0.0.1/8",
  "::1/128",
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "fc00::/7",
] as const

export type ExpectedContentType = "json" | "multipart" | "none"

export interface MutatingGuardOptions {
  expectedContentType?: ExpectedContentType
  allowAdminOrigin?: boolean
}

export type FieldKind = "string" | "number" | "integer" | "boolean" | "array" | "object" | "any"

export interface JsonFieldRule {
  type: FieldKind | readonly FieldKind[]
  required?: boolean
  nullable?: boolean
  minLength?: number
  maxLength?: number
  min?: number
  max?: number
  pattern?: RegExp
  enum?: readonly string[]
  maxItems?: number
  itemType?: FieldKind
}

export interface JsonObjectSchema {
  fields: Record<string, JsonFieldRule>
  allowUnknown?: boolean
}

export interface ReadBoundedJsonOptions {
  maxBytes?: number
  schema?: JsonObjectSchema
  allowEmpty?: boolean
}

export type RequestWithPeer = Request & {
  socket?: { remoteAddress?: string | null } | null
  ip?: string | null
}

function isLocalhostHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase()
  return h === "localhost" || h === "127.0.0.1" || h === "::1" || h.endsWith(".localhost")
}

function normalizeOrigin(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.toLowerCase() === "null") return null
  try {
    const u = new URL(trimmed)
    if (u.protocol !== "http:" && u.protocol !== "https:") return null
    return u.origin.toLowerCase()
  } catch {
    return null
  }
}

function validateProductionOriginUrl(raw: string, envVarName: string): string {
  const trimmed = raw.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`${envVarName} ("${trimmed}") is not a valid URL.`)
  }
  const local = isLocalhostHostname(parsed.hostname)
  if (parsed.protocol !== "https:" && !(local && parsed.protocol === "http:")) {
    throw new Error(
      `${envVarName} ("${trimmed}") must use https:// in production unless the domain is localhost.`
    )
  }
  return parsed.origin.toLowerCase()
}

/**
 * Validates required origin configuration on production startup (Item 8 / N15, 16).
 * Refuses a missing or non-https `STORE_URL` (or `STOREFRONT_URL`) unless the domain is localhost.
 */
export function assertStorefrontOriginConfig(
  env: Record<string, string | undefined> = process.env
): void {
  if ((env.NODE_ENV || "").trim().toLowerCase() !== "production") return
  if (env.NEXT_PHASE === "phase-production-build") return

  const rawStoreUrl = (env.STORE_URL || env.STOREFRONT_URL || "").trim()
  if (!rawStoreUrl) {
    throw new Error(
      "STORE_URL (or STOREFRONT_URL) is required in production and must be an https:// origin (unless localhost)."
    )
  }
  validateProductionOriginUrl(rawStoreUrl, "STORE_URL")

  const rawAdminUrl = (env.ADMIN_URL || "").trim()
  if (rawAdminUrl) {
    validateProductionOriginUrl(rawAdminUrl, "ADMIN_URL")
  }
}

/**
 * Computes allowed same-site origins (Item 8 / N15, 16):
 * - In production: ONLY the configured `STORE_URL` (fallback `STOREFRONT_URL`), plus `ADMIN_URL`
 *   when `allowAdminOrigin` is true. Nothing is ever derived from `Host`, `X-Forwarded-Host`,
 *   `X-Forwarded-Proto`, or `req.url`.
 * - In development: configured URLs plus localhost / 127.0.0.1 origins. Never trusts `X-Forwarded-Host`.
 */
export function getAllowedSiteOrigins(
  req: Request,
  env: Record<string, string | undefined> = process.env,
  options: { allowAdminOrigin?: boolean } = {}
): Set<string> {
  const allowed = new Set<string>()
  const isProd = (env.NODE_ENV || "").trim().toLowerCase() === "production"

  if (isProd) {
    const rawStoreUrl = (env.STORE_URL || env.STOREFRONT_URL || "").trim()
    if (rawStoreUrl) {
      try {
        allowed.add(validateProductionOriginUrl(rawStoreUrl, "STORE_URL"))
      } catch {
        // Invalid/non-https STORE_URL -> fail closed (empty allowed set)
      }
    }
    if (options.allowAdminOrigin) {
      const rawAdminUrl = (env.ADMIN_URL || "").trim()
      if (rawAdminUrl) {
        try {
          allowed.add(validateProductionOriginUrl(rawAdminUrl, "ADMIN_URL"))
        } catch {
          // ignore invalid admin URL
        }
      }
    }
    return allowed
  }

  // Development / test: configured origins + localhost / 127.0.0.1 only (never X-Forwarded-Host)
  for (const rawUrl of [env.STORE_URL, env.STOREFRONT_URL, env.NEXT_PUBLIC_SITE_URL]) {
    const norm = normalizeOrigin(rawUrl)
    if (norm) allowed.add(norm)
  }
  if (options.allowAdminOrigin && env.ADMIN_URL) {
    const norm = normalizeOrigin(env.ADMIN_URL)
    if (norm) allowed.add(norm)
  }

  allowed.add("http://localhost:58000")
  allowed.add("http://127.0.0.1:58000")
  allowed.add("http://localhost:3000")
  allowed.add("http://127.0.0.1:3000")

  try {
    const reqUrl = new URL(req.url)
    if (
      (reqUrl.protocol === "http:" || reqUrl.protocol === "https:") &&
      isLocalhostHostname(reqUrl.hostname)
    ) {
      allowed.add(reqUrl.origin.toLowerCase())
    }
  } catch {
    // ignore malformed req.url
  }

  return allowed
}

function contentTypeMatches(headerValue: string | null, expected: ExpectedContentType): boolean {
  const ct = (headerValue || "").split(";")[0]?.trim().toLowerCase() || ""
  if (expected === "json") {
    return ct === "application/json" || ct.endsWith("+json")
  }
  if (expected === "multipart") {
    return ct === "multipart/form-data"
  }
  // expected === "none": empty content-type or application/json allowed
  return ct === "" || ct === "application/json" || ct.endsWith("+json")
}

/**
 * Shared guard for EVERY state-changing storefront `/api` route (POST, PUT, PATCH, DELETE).
 * - Refuses requests unless `Origin` matches the site origin OR `Sec-Fetch-Site: same-origin` (when Origin is omitted).
 * - Refuses requests whose `Content-Type` does not match what the route expects.
 */
export function guardMutatingRequest(
  req: Request,
  options: MutatingGuardOptions = {}
): NextResponse | null {
  const expectedContentType = options.expectedContentType ?? "json"
  const originHeader = req.headers.get("origin")
  const secFetchSite = (req.headers.get("sec-fetch-site") || "").trim().toLowerCase()

  const allowedOrigins = getAllowedSiteOrigins(req, process.env, {
    allowAdminOrigin: options.allowAdminOrigin,
  })

  if (originHeader !== null && originHeader.trim() !== "") {
    const normalizedOrigin = normalizeOrigin(originHeader)
    if (!normalizedOrigin || !allowedOrigins.has(normalizedOrigin)) {
      return NextResponse.json(
        { error: "Cross-origin request refused." },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      )
    }
  } else if (secFetchSite !== "same-origin") {
    return NextResponse.json(
      { error: "Missing required same-origin header." },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    )
  }

  if (!contentTypeMatches(req.headers.get("content-type"), expectedContentType)) {
    return NextResponse.json(
      { error: "Unsupported Content-Type." },
      { status: 415, headers: { "Cache-Control": "no-store" } }
    )
  }

  return null
}

/**
 * Enforces a request body byte limit WHILE streaming (handles chunked transfer without
 * Content-Length or spoofed Content-Length) for both JSON and multipart routes (Item 10 / 21).
 */
export async function readBoundedRequestBytes(
  req: Request,
  maxBytes: number,
  tooLargeMessage = "Request body exceeds the maximum allowed size."
): Promise<
  | { ok: true; bytes: Uint8Array }
  | { ok: false; status: 400 | 413; error: string }
> {
  const rawLen = req.headers.get("content-length")
  const contentLength = rawLen ? Number(rawLen) : Number.NaN
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return {
      ok: false,
      status: 413,
      error: tooLargeMessage,
    }
  }

  if (req.body && typeof req.body.getReader === "function") {
    const reader = req.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value) {
          total += value.byteLength
          if (total > maxBytes) {
            await reader.cancel().catch(() => {})
            return {
              ok: false,
              status: 413,
              error: tooLargeMessage,
            }
          }
          chunks.push(value)
        }
      }
    } catch {
      return { ok: false, status: 400, error: "Could not read request body." }
    }
    const merged = new Uint8Array(total)
    let offset = 0
    for (const c of chunks) {
      merged.set(c, offset)
      offset += c.byteLength
    }
    return { ok: true, bytes: merged }
  }

  try {
    const buf = new Uint8Array(await req.arrayBuffer())
    if (buf.byteLength > maxBytes) {
      return {
        ok: false,
        status: 413,
        error: tooLargeMessage,
      }
    }
    return { ok: true, bytes: buf }
  } catch {
    return { ok: false, status: 400, error: "Could not read request body." }
  }
}

function matchesFieldKind(val: unknown, kind: FieldKind): boolean {
  switch (kind) {
    case "any":
      return true
    case "string":
      return typeof val === "string"
    case "number":
      return typeof val === "number" && Number.isFinite(val)
    case "integer":
      return typeof val === "number" && Number.isInteger(val)
    case "boolean":
      return typeof val === "boolean"
    case "array":
      return Array.isArray(val)
    case "object":
      return isPlainObject(val)
  }
}

export function validateJsonObjectSchema(
  data: Record<string, unknown>,
  schema: JsonObjectSchema
): { ok: true } | { ok: false; error: string } {
  if (!schema.allowUnknown) {
    for (const key of Object.keys(data)) {
      if (!(key in schema.fields)) {
        return { ok: false, error: `Unexpected field "${key}".` }
      }
    }
  }

  for (const [key, rule] of Object.entries(schema.fields)) {
    const value = data[key]
    if (value === undefined) {
      if (rule.required) {
        return { ok: false, error: `Field "${key}" is required.` }
      }
      continue
    }
    if (value === null) {
      if (rule.nullable) continue
      if (rule.required) {
        return { ok: false, error: `Field "${key}" cannot be null.` }
      }
      return { ok: false, error: `Field "${key}" cannot be null.` }
    }

    const kinds = Array.isArray(rule.type) ? rule.type : [rule.type]
    if (!kinds.some((k) => matchesFieldKind(value, k))) {
      return {
        ok: false,
        error: `Field "${key}" has an invalid type.`,
      }
    }

    if (typeof value === "string") {
      if (rule.minLength !== undefined && value.trim().length < rule.minLength) {
        return { ok: false, error: `Field "${key}" is too short.` }
      }
      if (rule.maxLength !== undefined && value.length > rule.maxLength) {
        return { ok: false, error: `Field "${key}" exceeds maximum length.` }
      }
      if (rule.pattern && !rule.pattern.test(value)) {
        return { ok: false, error: `Field "${key}" has an invalid format.` }
      }
      if (rule.enum && !rule.enum.includes(value)) {
        return { ok: false, error: `Field "${key}" must be one of the allowed values.` }
      }
    }

    if (typeof value === "number") {
      if (rule.min !== undefined && value < rule.min) {
        return { ok: false, error: `Field "${key}" is below the minimum value.` }
      }
      if (rule.max !== undefined && value > rule.max) {
        return { ok: false, error: `Field "${key}" exceeds the maximum value.` }
      }
    }

    if (Array.isArray(value)) {
      if (rule.maxItems !== undefined && value.length > rule.maxItems) {
        return { ok: false, error: `Field "${key}" has too many items.` }
      }
      if (rule.itemType) {
        for (let i = 0; i < value.length; i += 1) {
          if (!matchesFieldKind(value[i], rule.itemType)) {
            return { ok: false, error: `Field "${key}[${i}]" has an invalid type.` }
          }
        }
      }
    }
  }

  return { ok: true }
}

/**
 * Enforce request body byte limit WHILE streaming (handles chunked transfer without Content-Length),
 * require a plain JSON object (rejects null, arrays, and primitives — Item 10 / N14),
 * and optionally validate fields against a declarative schema.
 */
export async function readBoundedJsonBody<T = Record<string, unknown>>(
  req: Request,
  maxBytesOrOptions: number | ReadBoundedJsonOptions = MAX_STOREFRONT_JSON_BYTES
): Promise<
  | { ok: true; data: T }
  | { ok: false; status: 400 | 413; error: string }
> {
  const opts: ReadBoundedJsonOptions =
    typeof maxBytesOrOptions === "number"
      ? { maxBytes: maxBytesOrOptions }
      : maxBytesOrOptions
  const maxBytes = opts.maxBytes ?? MAX_STOREFRONT_JSON_BYTES

  const bytesRes = await readBoundedRequestBytes(req, maxBytes)
  if (!bytesRes.ok) return bytesRes

  const rawText = new TextDecoder("utf-8", { fatal: false }).decode(bytesRes.bytes)
  if (!rawText.trim()) {
    if (opts.allowEmpty === false) {
      return { ok: false, status: 400, error: "Request body must be a JSON object." }
    }
    const emptyObj = {} as Record<string, unknown>
    if (opts.schema) {
      const valid = validateJsonObjectSchema(emptyObj, opts.schema)
      if (!valid.ok) return { ok: false, status: 400, error: valid.error }
    }
    return { ok: true, data: emptyObj as T }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON body." }
  }

  // N14: Reject null, arrays, strings, numbers, booleans — must be a plain JSON object
  if (!isPlainObject(parsed)) {
    return { ok: false, status: 400, error: "Request body must be a JSON object." }
  }

  if (opts.schema) {
    const valid = validateJsonObjectSchema(parsed, opts.schema)
    if (!valid.ok) {
      return { ok: false, status: 400, error: valid.error }
    }
  }

  return { ok: true, data: parsed as T }
}

export function normalizeIpAddress(raw: string | null | undefined): string {
  if (!raw) return ""
  let s = raw.trim()
  if (!s) return ""
  if (s.startsWith("[")) {
    const end = s.indexOf("]")
    if (end > 1) s = s.slice(1, end)
  } else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(s)) {
    s = s.split(":")[0] || ""
  }
  if (s.toLowerCase().startsWith("::ffff:")) {
    const v4 = s.slice(7)
    if (isIP(v4) === 4) return v4
  }
  const zoneIdx = s.indexOf("%")
  if (zoneIdx > 0) s = s.slice(0, zoneIdx)
  return isIP(s) ? s.toLowerCase() : ""
}

function ipv4ToUint32(ip: string): number | null {
  const parts = ip.split(".")
  if (parts.length !== 4) return null
  let out = 0
  for (const p of parts) {
    const n = Number(p)
    if (!Number.isInteger(n) || n < 0 || n > 255) return null
    out = (out << 8) | n
  }
  return out >>> 0
}

function ipv6ToBigInt(ip: string): bigint | null {
  let addr = ip.toLowerCase()
  const lastColon = addr.lastIndexOf(":")
  if (lastColon >= 0 && addr.slice(lastColon + 1).includes(".")) {
    const v4 = ipv4ToUint32(addr.slice(lastColon + 1))
    if (v4 === null) return null
    const hi = ((v4 >>> 16) & 0xffff).toString(16)
    const lo = (v4 & 0xffff).toString(16)
    addr = `${addr.slice(0, lastColon + 1)}${hi}:${lo}`
  }
  const halves = addr.split("::")
  if (halves.length > 2) return null
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : []
  const missing = 8 - (left.length + right.length)
  if (halves.length === 1 && left.length !== 8) return null
  if (halves.length === 2 && missing < 0) return null
  const groups = [
    ...left,
    ...Array.from({ length: halves.length === 2 ? missing : 0 }, () => "0"),
    ...right,
  ]
  if (groups.length !== 8) return null
  let out = 0n
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null
    out = (out << 16n) | BigInt(parseInt(g, 16))
  }
  return out
}

export function ipMatchesCidr(rawIp: string, rawCidr: string): boolean {
  const ip = normalizeIpAddress(rawIp)
  if (!ip) return false
  const trimmed = rawCidr.trim()
  if (!trimmed) return false
  const slashIdx = trimmed.indexOf("/")
  const baseRaw = slashIdx >= 0 ? trimmed.slice(0, slashIdx).trim() : trimmed
  const prefixRaw = slashIdx >= 0 ? trimmed.slice(slashIdx + 1).trim() : ""
  const baseIp = normalizeIpAddress(baseRaw)
  if (!baseIp) return false
  const ipVer = isIP(ip)
  if (ipVer !== isIP(baseIp)) return false

  if (ipVer === 4) {
    const prefix = prefixRaw ? Number(prefixRaw) : 32
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false
    const a = ipv4ToUint32(ip)
    const b = ipv4ToUint32(baseIp)
    if (a === null || b === null) return false
    if (prefix === 0) return true
    const mask = (0xffffffff << (32 - prefix)) >>> 0
    return (a & mask) === (b & mask)
  }

  if (ipVer === 6) {
    const prefix = prefixRaw ? Number(prefixRaw) : 128
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > 128) return false
    const a = ipv6ToBigInt(ip)
    const b = ipv6ToBigInt(baseIp)
    if (a === null || b === null) return false
    const shift = BigInt(128 - prefix)
    return (a >> shift) === (b >> shift)
  }

  return false
}

export function parseTrustedProxyCidrs(
  env: Record<string, string | undefined> = process.env
): string[] {
  const raw = env.TRUSTED_PROXY_CIDRS?.trim()
  if (!raw) return [...DEFAULT_TRUSTED_PROXY_CIDRS]
  return raw
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

export function isTrustedProxyPeer(
  peerIp: string,
  cidrs: readonly string[] = parseTrustedProxyCidrs()
): boolean {
  const normalized = normalizeIpAddress(peerIp)
  if (!normalized) return false
  return cidrs.some((cidr) => ipMatchesCidr(normalized, cidr))
}

export function signBffAuthHeader(
  ip: string,
  secret: string | undefined,
  nowMs = Date.now()
): string | null {
  const normIp = normalizeIpAddress(ip)
  const cleanSecret = typeof secret === "string" ? secret.trim() : ""
  if (!normIp || !cleanSecret) return null
  const ts = Math.floor(nowMs / 1000)
  const sig = createHmac("sha256", cleanSecret)
    .update(`v1:${normIp}:${ts}`, "utf8")
    .digest("hex")
  return `v1.${ts}.${sig}`
}

/**
 * Resolves the shopper's IP address on the storefront following the single trust chain (Item 7 / N05):
 * - When the direct peer address is present and NOT in `TRUSTED_PROXY_CIDRS`, ignores `X-Forwarded-For`
 *   and returns the socket peer address.
 * - When the direct peer is Caddy (inside `TRUSTED_PROXY_CIDRS`, or internal-only Next.js behind Caddy),
 *   reads Caddy's overwritten `X-Forwarded-For` (walking right-to-left if multiple hops exist).
 */
export function resolveStorefrontShopperIp(
  req: RequestWithPeer,
  env: Record<string, string | undefined> = process.env
): string {
  const trustedCidrs = parseTrustedProxyCidrs(env)
  const directPeer =
    normalizeIpAddress(req.socket?.remoteAddress) || normalizeIpAddress(req.ip)

  if (directPeer && !isTrustedProxyPeer(directPeer, trustedCidrs)) {
    return directPeer
  }

  const xff = req.headers.get("x-forwarded-for")
  if (xff) {
    const chain = xff
      .split(",")
      .map((part) => normalizeIpAddress(part))
      .filter(Boolean)
    if (chain.length > 0) {
      for (let i = chain.length - 1; i >= 0; i -= 1) {
        if (!isTrustedProxyPeer(chain[i], trustedCidrs)) {
          return chain[i]
        }
      }
      return chain[chain.length - 1]
    }
  }

  const realIp = normalizeIpAddress(req.headers.get("x-real-ip"))
  if (realIp) return realIp

  return directPeer || ""
}

/**
 * Forward shopper client IP consistently from every storefront BFF `/api` route to the backend
 * signed with `X-BFF-Auth` (HMAC over address + timestamp, 60s life) using `BFF_AUTH_SECRET` (Item 7 / N05, 18).
 */
export function forwardShopperIpHeaders(
  req: RequestWithPeer,
  env: Record<string, string | undefined> = process.env,
  nowMs = Date.now()
): Record<string, string> {
  const shopperIp = resolveStorefrontShopperIp(req, env)
  if (!shopperIp) return {}

  const headers: Record<string, string> = {
    "x-forwarded-for": shopperIp,
    "x-real-ip": shopperIp,
  }

  const authHeader = signBffAuthHeader(shopperIp, env.BFF_AUTH_SECRET, nowMs)
  if (authHeader) {
    headers[BFF_AUTH_HEADER] = authHeader
  }

  return headers
}

/**
 * Builds authenticated BFF headers (`X-Forwarded-For`, `X-Real-IP`, `X-BFF-Auth`) for
 * storefront-to-backend `/store/pod/*` calls (N16).
 * - When an incoming shopper `req` has a resolvable IP, signs that real shopper IP.
 * - For internal SSR / sitemap / background calls without an incoming shopper IP, signs
 *   loopback `127.0.0.1` so the backend BFF gate accepts the storefront call.
 */
export function buildBffAuthHeaders(
  req?: RequestWithPeer | null,
  env: Record<string, string | undefined> = process.env,
  nowMs = Date.now()
): Record<string, string> {
  if (req) {
    const forwarded = forwardShopperIpHeaders(req, env, nowMs)
    if (forwarded[BFF_AUTH_HEADER]) {
      return forwarded
    }
    if (forwarded["x-forwarded-for"] && !env.BFF_AUTH_SECRET?.trim()) {
      return forwarded
    }
  }

  const secret = env.BFF_AUTH_SECRET?.trim()
  if (!secret) {
    return req ? forwardShopperIpHeaders(req, env, nowMs) : {}
  }

  const fallbackIp = "127.0.0.1"
  const sig = signBffAuthHeader(fallbackIp, secret, nowMs)
  if (!sig) return {}
  return {
    "x-forwarded-for": fallbackIp,
    "x-real-ip": fallbackIp,
    [BFF_AUTH_HEADER]: sig,
  }
}
