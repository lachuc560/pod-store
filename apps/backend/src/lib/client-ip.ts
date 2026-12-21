import { createHmac, timingSafeEqual } from "node:crypto"
import { isIP } from "node:net"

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

export interface RequestLikeForIp {
  headers: Record<string, string | string[] | undefined>
  socket?: { remoteAddress?: string | null } | null
  ip?: string | null
}

export function normalizeIpAddress(raw: string | null | undefined): string {
  if (typeof raw !== "string") return ""
  let cleaned = raw.trim()
  if (!cleaned) return ""
  // Strip brackets around IPv6 like [::1]:1234
  if (cleaned.startsWith("[")) {
    const closeIdx = cleaned.indexOf("]")
    if (closeIdx > 1) cleaned = cleaned.slice(1, closeIdx)
  } else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(cleaned)) {
    cleaned = cleaned.split(":")[0] || ""
  }
  // Strip IPv4-mapped IPv6 prefix ::ffff:
  if (cleaned.toLowerCase().startsWith("::ffff:")) {
    const v4 = cleaned.slice(7)
    if (isIP(v4) === 4) return v4
  }
  // Strip IPv6 zone index (e.g., fe80::1%eth0)
  const zoneIdx = cleaned.indexOf("%")
  if (zoneIdx > 0) cleaned = cleaned.slice(0, zoneIdx)
  return isIP(cleaned) ? cleaned.toLowerCase() : ""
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
  // Handle trailing IPv4 in IPv6 (e.g. ::ffff:192.0.2.128)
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
  const baseVer = isIP(baseIp)
  if (ipVer !== baseVer) return false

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
    if (prefix === 0) return true
    const shift = BigInt(128 - prefix)
    return (a >> shift) === (b >> shift)
  }

  return false
}

export function parseTrustedProxyCidrs(
  env: Record<string, string | undefined> = process.env
): string[] {
  const raw = env.TRUSTED_PROXY_CIDRS?.trim()
  if (!raw) {
    return [...DEFAULT_TRUSTED_PROXY_CIDRS]
  }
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

export function getDirectPeerIp(req: RequestLikeForIp): string {
  const sock = req.socket?.remoteAddress
  const normalizedSock = normalizeIpAddress(sock)
  if (normalizedSock) return normalizedSock
  const normalizedIp = normalizeIpAddress(req.ip)
  if (normalizedIp) return normalizedIp
  return ""
}

/**
 * Signs a forwarded shopper IP address with HMAC-SHA256 over `v1:<ip>:<timestampSec>`.
 * Valid for `BFF_AUTH_TTL_SECONDS` (60 seconds).
 */
export function signBffAuthHeader(
  ip: string,
  secret: string,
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
 * Verifies an `X-BFF-Auth` header (`v1.<timestampSec>.<hmacHex>`) against the forwarded IP,
 * shared `BFF_AUTH_SECRET`, and 60-second validity window.
 */
export function verifyBffAuthHeader(
  rawHeader: string | string[] | undefined,
  ip: string,
  secret: string | undefined,
  nowMs = Date.now()
): boolean {
  const normIp = normalizeIpAddress(ip)
  const cleanSecret = typeof secret === "string" ? secret.trim() : ""
  if (!normIp || !cleanSecret) return false

  const headerVal = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader
  if (typeof headerVal !== "string") return false
  const parts = headerVal.trim().split(".")
  if (parts.length !== 3 || parts[0] !== "v1") return false

  const ts = Number(parts[1])
  const providedHex = parts[2]
  if (!Number.isInteger(ts) || !/^[0-9a-f]{64}$/i.test(providedHex)) return false

  const nowSec = Math.floor(nowMs / 1000)
  if (Math.abs(nowSec - ts) > BFF_AUTH_TTL_SECONDS) return false

  const expectedHex = createHmac("sha256", cleanSecret)
    .update(`v1:${normIp}:${ts}`, "utf8")
    .digest("hex")

  const a = Buffer.from(providedHex.toLowerCase(), "hex")
  const b = Buffer.from(expectedHex, "hex")
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function extractCandidateForwardedIp(
  req: RequestLikeForIp,
  trustedCidrs: readonly string[]
): string {
  const rawXff = req.headers["x-forwarded-for"]
  const xffStr = Array.isArray(rawXff) ? rawXff.join(",") : rawXff
  if (typeof xffStr === "string" && xffStr.trim()) {
    const chain = xffStr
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
  const rawRealIp = req.headers["x-real-ip"]
  const realIp = normalizeIpAddress(Array.isArray(rawRealIp) ? rawRealIp[0] : rawRealIp)
  return realIp || ""
}

/**
 * Single canonical client IP extractor used across rate limiting, uploads,
 * reviews, support, and storefront-proxied routes (Item 7 / N05, 18).
 *
 * Accepts a forwarded shopper address (`X-Forwarded-For` / `X-Real-IP`) ONLY when:
 * 1. The direct socket peer is inside `TRUSTED_PROXY_CIDRS`, AND
 * 2. `X-BFF-Auth` carries a valid HMAC-SHA256 signature over `(ip, timestamp)` within 60 seconds
 *    signed with `BFF_AUTH_SECRET`.
 *
 * Otherwise ignores forwarded IP headers and attributes the request to the direct socket peer.
 */
export function clientIp(
  req: RequestLikeForIp,
  env: Record<string, string | undefined> = process.env,
  nowMs = Date.now()
): string {
  const peer = getDirectPeerIp(req)
  const trustedCidrs = parseTrustedProxyCidrs(env)

  if (!peer || !isTrustedProxyPeer(peer, trustedCidrs)) {
    return peer || "unknown"
  }

  const candidate = extractCandidateForwardedIp(req, trustedCidrs)
  if (
    candidate &&
    verifyBffAuthHeader(req.headers[BFF_AUTH_HEADER], candidate, env.BFF_AUTH_SECRET, nowMs)
  ) {
    return candidate
  }

  return peer
}

/**
 * Verifies that a request arrived from a trusted proxy/BFF peer AND carries a valid,
 * non-expired `X-BFF-Auth` HMAC signature matching the forwarded shopper IP (N16).
 */
export function hasValidBffAuth(
  req: RequestLikeForIp,
  env: Record<string, string | undefined> = process.env,
  nowMs = Date.now()
): boolean {
  const peer = getDirectPeerIp(req)
  const trustedCidrs = parseTrustedProxyCidrs(env)
  if (!peer || !isTrustedProxyPeer(peer, trustedCidrs)) {
    return false
  }
  const candidate = extractCandidateForwardedIp(req, trustedCidrs)
  if (!candidate) return false
  return verifyBffAuthHeader(req.headers[BFF_AUTH_HEADER], candidate, env.BFF_AUTH_SECRET, nowMs)
}

/**
 * Admin ingress IP extractor for routes proxied directly by Caddy (`/app`, `/admin`)
 * where Caddy overwrites `X-Forwarded-For` with `{remote_host}` and enforces `CADDY_ADMIN_ALLOW_IPS`.
 * Prefers a valid `X-BFF-Auth` signature when present; otherwise uses Caddy's overwritten
 * `X-Forwarded-For` only when the direct socket peer is in `TRUSTED_PROXY_CIDRS`.
 */
export function adminClientIp(
  req: RequestLikeForIp,
  env: Record<string, string | undefined> = process.env,
  nowMs = Date.now()
): string {
  const peer = getDirectPeerIp(req)
  const trustedCidrs = parseTrustedProxyCidrs(env)

  if (!peer || !isTrustedProxyPeer(peer, trustedCidrs)) {
    return peer || "unknown"
  }

  const candidate = extractCandidateForwardedIp(req, trustedCidrs)
  if (
    candidate &&
    verifyBffAuthHeader(req.headers[BFF_AUTH_HEADER], candidate, env.BFF_AUTH_SECRET, nowMs)
  ) {
    return candidate
  }

  return candidate || peer
}

/**
 * Reads X-Forwarded-Host ONLY when the direct peer is inside TRUSTED_PROXY_CIDRS.
 * Otherwise uses the direct HTTP Host header only.
 */
export function trustedForwardedHost(
  req: RequestLikeForIp,
  env: Record<string, string | undefined> = process.env
): string {
  const peer = getDirectPeerIp(req)
  const trustedCidrs = parseTrustedProxyCidrs(env)
  const canTrustProxy = Boolean(peer && isTrustedProxyPeer(peer, trustedCidrs))

  const rawHostHeader = canTrustProxy
    ? req.headers["x-forwarded-host"] || req.headers.host
    : req.headers.host
  const first = Array.isArray(rawHostHeader) ? rawHostHeader[0] : rawHostHeader || ""
  const firstHost = first.split(",")[0]?.trim() || ""
  // Strip optional port
  if (firstHost.startsWith("[")) {
    const closeIdx = firstHost.indexOf("]")
    return (closeIdx > 0 ? firstHost.slice(0, closeIdx + 1) : firstHost).toLowerCase()
  }
  return firstHost.split(":")[0].trim().toLowerCase()
}

export function ipMatchesAnyAllowed(ip: string, allowList: readonly string[]): boolean {
  const normalized = normalizeIpAddress(ip)
  if (!normalized) return false
  return allowList.some((entry) => ipMatchesCidr(normalized, entry))
}
