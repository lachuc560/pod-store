import { createHmac, timingSafeEqual } from "node:crypto"
import { existsSync, lstatSync, realpathSync } from "node:fs"
import { join, resolve, sep } from "node:path"
import { signUploadUrl } from "../../lib/upload-security"

// Item 23 (R26): 7-day supplier link lifetime
export const DEFAULT_PRINT_ASSET_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const DEFAULT_SUPPLIER_PHOTO_TTL_MS = 7 * 24 * 60 * 60 * 1000

// Item 22 (R29): strict allow-list for private asset keys (no slashes, no traversal, no percent encoding)
export const SAFE_ASSET_KEY_RE = /^[A-Za-z0-9._-]+$/

export function isValidAssetKey(key: string): boolean {
  if (typeof key !== "string" || !key) return false
  if (!SAFE_ASSET_KEY_RE.test(key)) return false
  if (key === "." || key === ".." || key.includes("..")) return false
  return true
}

/**
 * Resolves a private asset key strictly inside `privateRoot`:
 * - Matches SAFE_ASSET_KEY_RE (`^[A-Za-z0-9._-]+$`)
 * - Refuses symlinks (checked via lstat)
 * - Resolves with realpathSync and verifies containment inside realpathSync(privateRoot)
 */
export function resolveContainedPrivateAssetPath(
  privateRoot: string,
  storageKey: string
): { ok: true; filePath: string } | { ok: false; error: string } {
  if (!isValidAssetKey(storageKey)) {
    return { ok: false, error: `Invalid asset key "${storageKey}".` }
  }

  const absRoot = resolve(privateRoot)
  if (!existsSync(absRoot)) {
    return { ok: false, error: "Private asset root does not exist." }
  }

  let realRoot: string
  try {
    realRoot = realpathSync(absRoot)
  } catch {
    return { ok: false, error: "Unable to resolve private asset root." }
  }

  const candidate = join(absRoot, storageKey)
  if (!existsSync(candidate)) {
    return { ok: false, error: "Asset file not found." }
  }

  let lstat
  try {
    lstat = lstatSync(candidate)
  } catch {
    return { ok: false, error: "Asset file cannot be inspected." }
  }

  if (lstat.isSymbolicLink()) {
    return { ok: false, error: "Symlinks are refused in private asset storage." }
  }
  if (!lstat.isFile()) {
    return { ok: false, error: "Asset path is not a regular file." }
  }

  let realCandidate: string
  try {
    realCandidate = realpathSync(candidate)
  } catch {
    return { ok: false, error: "Unable to resolve real asset path." }
  }

  const rootPrefix = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`
  if (!realCandidate.startsWith(rootPrefix)) {
    return { ok: false, error: "Asset path escapes private root." }
  }

  return { ok: true, filePath: realCandidate }
}

export function getFulfilSigningSecret(
  env: Record<string, string | undefined> = process.env
): string {
  const secret = (
    env.ASSET_SIGNING_SECRET ||
    env.FULFIL_SIGNING_SECRET ||
    env.UPLOAD_SIGNING_SECRET ||
    env.COOKIE_SECRET ||
    ""
  ).trim()
  if (!secret) {
    throw new Error(
      "Missing ASSET_SIGNING_SECRET (or FULFIL_SIGNING_SECRET / UPLOAD_SIGNING_SECRET / COOKIE_SECRET) environment variable."
    )
  }
  return secret
}

export function getFulfilVerificationSecrets(
  env: Record<string, string | undefined> = process.env
): string[] {
  const secrets: string[] = []
  const primary = getFulfilSigningSecret(env)
  secrets.push(primary)
  const previous = (env.ASSET_SIGNING_SECRET_PREVIOUS || "").trim()
  if (previous && !secrets.includes(previous)) {
    secrets.push(previous)
  }
  return secrets
}

function isLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "")
  return (
    h === "localhost" ||
    h === "127.0.0.1" ||
    h === "0.0.0.0" ||
    h === "::1" ||
    h.endsWith(".localhost")
  )
}

/**
 * Resolves the public origin used for supplier-facing signed asset URLs (Item 23 / R30).
 * In production (`NODE_ENV=production`), `PUBLIC_ASSET_BASE_URL` is REQUIRED, must be `https://`,
 * and must never point to localhost / loopback.
 */
export function resolvePublicAssetBaseUrl(
  env: Record<string, string | undefined> = process.env,
  explicitBaseUrl?: string
): string {
  const isProd = env.NODE_ENV === "production"
  const raw = (
    explicitBaseUrl ||
    env.PUBLIC_ASSET_BASE_URL ||
    (isProd ? "" : env.MEDUSA_BACKEND_URL || "")
  )
    .trim()
    .replace(/\/+$/, "")

  if (isProd) {
    if (!raw) {
      throw new Error(
        "PUBLIC_ASSET_BASE_URL must be configured as an https:// non-localhost origin in production."
      )
    }
    let parsed: URL
    try {
      parsed = new URL(raw)
    } catch {
      throw new Error(`Invalid PUBLIC_ASSET_BASE_URL "${raw}".`)
    }
    if (parsed.protocol !== "https:") {
      throw new Error(
        `PUBLIC_ASSET_BASE_URL must use https:// in production (got "${parsed.protocol}").`
      )
    }
    if (isLocalHostname(parsed.hostname)) {
      throw new Error(
        `PUBLIC_ASSET_BASE_URL must not point to localhost in production (got "${parsed.hostname}").`
      )
    }
    return raw
  }

  if (raw) {
    return raw
  }
  const port = (env.PORT || "59000").trim()
  return `http://localhost:${port}`
}

export function resolveBackendOrigin(
  env: Record<string, string | undefined> = process.env
): string {
  return resolvePublicAssetBaseUrl(env)
}

export function signPrintAssetKey(
  storageKey: string,
  nowMs = Date.now(),
  ttlMs = DEFAULT_PRINT_ASSET_TTL_MS,
  env: Record<string, string | undefined> = process.env
): { exp: number; sig: string; query: string } {
  if (!isValidAssetKey(storageKey)) {
    throw new Error(`Refusing to sign invalid asset key "${storageKey}".`)
  }
  const exp = Math.floor((nowMs + ttlMs) / 1000)
  const secret = getFulfilSigningSecret(env)
  const sig = createHmac("sha256", secret).update(`print:${storageKey}:${exp}`).digest("hex")
  return {
    exp,
    sig,
    query: `key=${encodeURIComponent(storageKey)}&exp=${exp}&sig=${sig}`,
  }
}

export function verifyPrintAssetSignature(
  storageKey: string,
  expRaw: string | undefined,
  sigRaw: string | undefined,
  nowMs = Date.now(),
  env: Record<string, string | undefined> = process.env
): boolean {
  if (!isValidAssetKey(storageKey) || !expRaw || !sigRaw) return false
  if (!/^\d{10,13}$/.test(expRaw) || !/^[a-f0-9]{64}$/.test(sigRaw)) return false

  const expSec = Number(expRaw)
  if (!Number.isFinite(expSec) || expSec * 1000 < nowMs) return false

  let secrets: string[]
  try {
    secrets = getFulfilVerificationSecrets(env)
  } catch {
    return false
  }

  const sigBuf = Buffer.from(sigRaw, "hex")
  for (const secret of secrets) {
    const expected = createHmac("sha256", secret)
      .update(`print:${storageKey}:${expSec}`)
      .digest("hex")
    const expectedBuf = Buffer.from(expected, "hex")
    if (sigBuf.length === expectedBuf.length && timingSafeEqual(sigBuf, expectedBuf)) {
      return true
    }
  }
  return false
}

export function buildSignedPrintAssetUrl(
  storageKey: string,
  options?: {
    nowMs?: number
    ttlMs?: number
    baseUrl?: string
    env?: Record<string, string | undefined>
  }
): { url: string; expiresAt: string; exp: number } {
  const env = options?.env ?? process.env
  const signed = signPrintAssetKey(
    storageKey,
    options?.nowMs,
    options?.ttlMs ?? DEFAULT_PRINT_ASSET_TTL_MS,
    env
  )
  const origin = resolvePublicAssetBaseUrl(env, options?.baseUrl)
  return {
    url: `${origin}/fulfil/assets?${signed.query}`,
    expiresAt: new Date(signed.exp * 1000).toISOString(),
    exp: signed.exp,
  }
}

export function buildSignedSupplierPhotoUrl(
  uploadId: string,
  options?: {
    nowMs?: number
    ttlMs?: number
    baseUrl?: string
    env?: Record<string, string | undefined>
  }
): { url: string; expiresAt: string; exp: number } {
  const env = options?.env ?? process.env
  const signed = signUploadUrl(
    uploadId,
    options?.nowMs ?? Date.now(),
    options?.ttlMs ?? DEFAULT_SUPPLIER_PHOTO_TTL_MS,
    env
  )
  const origin = resolvePublicAssetBaseUrl(env, options?.baseUrl)
  return {
    url: `${origin}/fulfil/uploads/${encodeURIComponent(uploadId)}?${signed.query}`,
    expiresAt: new Date(signed.exp * 1000).toISOString(),
    exp: signed.exp,
  }
}
