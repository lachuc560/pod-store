import { randomBytes } from "node:crypto"
import { resolveStoreUrl } from "../lib/store-url"
import { tmpdir } from "node:os"
import {
  authenticate,
  defineMiddlewares,
  type MedusaNextFunction,
  type MedusaRequest,
  type MedusaResponse,
} from "@medusajs/framework/http"
import { MAX_UPLOAD_BYTES } from "@pod-store/personalizer"
import multer from "multer"
import {
  adminClientIp,
  clientIp,
  hasValidBffAuth,
  ipMatchesAnyAllowed,
  trustedForwardedHost,
} from "../lib/client-ip"
import {
  createRateLimitMiddleware,
  DEFAULT_RATE_LIMITS,
} from "./rate-limit"
import { requireAdminRoles } from "../lib/admin-rbac"

export const MAX_PHOTO_UPLOAD_BYTES = MAX_UPLOAD_BYTES
export const MAX_PHOTO_REQUEST_BYTES = MAX_PHOTO_UPLOAD_BYTES + 1024 * 1024 // 20 MB file + 1 MB multipart overhead
const MAX_WEBHOOK_BYTES = 1024 * 1024 // 1 MB
export const MAX_JSON_REQUEST_BYTES = 2 * 1024 * 1024 // 2 MB default limit for API requests

function applyBackendSecurityHeaders(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  res.setHeader("X-Content-Type-Options", "nosniff")
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin")
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()")

  const path = req.path || req.originalUrl || ""
  const isAdminUi = path === "/app" || path.startsWith("/app/")
  if (!isAdminUi) {
    res.setHeader("X-Frame-Options", "DENY")
    res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
  } else {
    res.setHeader("X-Frame-Options", "SAMEORIGIN")
  }

  const forwardedProto = String(req.headers["x-forwarded-proto"] || "").toLowerCase()
  if (forwardedProto === "https" || process.env.NODE_ENV === "production") {
    res.setHeader("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload")
  }
  next()
}

/**
 * Enforces request size limits both via Content-Length AND while the body streams
 * (so chunked requests without Content-Length are cut off at the exact same limit).
 */
export function enforceStreamingBodyLimit(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction,
  maxBytes: number,
  label = "2 MB"
): void {
  const rawLen = req.headers["content-length"]
  const contentLength = typeof rawLen === "string" ? Number(rawLen) : Number.NaN
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    res.status(413).json({ error: `Request body exceeds the ${label} limit.` })
    return
  }

  // If the stream is still readable, count incoming chunks in real time
  if (
    typeof req.on === "function" &&
    req.readable &&
    !req.readableEnded &&
    !req.complete
  ) {
    let received = 0
    let rejected = false
    const onData = (chunk: Buffer | string) => {
      if (rejected) return
      received += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk)
      if (received > maxBytes) {
        rejected = true
        req.off("data", onData)
        req.pause?.()
        if (!res.headersSent) {
          res.status(413).json({ error: `Request body exceeds the ${label} limit.` })
        }
        req.destroy?.()
      }
    }
    req.on("data", onData)
    res.once?.("finish", () => req.off?.("data", onData))
    res.once?.("close", () => req.off?.("data", onData))
  }

  next()
}

function enforceGeneralRequestLimit(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const path = req.path || req.originalUrl || ""
  if (path.startsWith("/store/pod/uploads")) {
    next()
    return
  }
  enforceStreamingBodyLimit(req, res, next, MAX_JSON_REQUEST_BYTES, "2 MB")
}

/**
 * Enforce admin access policy in production using ONLY trusted-proxy-verified host and IP.
 * Requires every configured restriction (ADMIN_DOMAIN and ADMIN_ALLOW_IPS) to pass;
 * fails closed (403) in production if neither restriction is configured.
 */
export function enforceAdminAccessPolicy(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  if (process.env.NODE_ENV !== "production") {
    next()
    return
  }

  const allowedHost = (process.env.ADMIN_DOMAIN || "").trim().toLowerCase()
  const allowIps = (process.env.ADMIN_ALLOW_IPS || "")
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)

  // Fail closed in production when no restriction is configured
  if (!allowedHost && allowIps.length === 0) {
    res.status(403).json({ error: "Admin access is restricted." })
    return
  }

  if (allowedHost) {
    const effectiveHost = trustedForwardedHost(req)
    if (!effectiveHost || effectiveHost !== allowedHost) {
      res.status(403).json({ error: "Admin access is restricted." })
      return
    }
  }

  if (allowIps.length > 0) {
    const ip = adminClientIp(req)
    if (!ipMatchesAnyAllowed(ip, allowIps)) {
      res.status(403).json({ error: "Admin access is restricted." })
      return
    }
  }

  next()
}

/**
 * N16: In production, shopper routes under `/store/pod/*` are reachable ONLY through
 * the storefront BFF with a valid HMAC-signed `X-BFF-Auth` header. Direct requests
 * lacking a valid `X-BFF-Auth` are refused with HTTP 403.
 */
export function enforceBffAuthForStorePod(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  if (process.env.NODE_ENV !== "production") {
    next()
    return
  }
  if (!hasValidBffAuth(req)) {
    res.status(403).json({ error: "Direct access to shopper backend routes is forbidden." })
    return
  }
  next()
}

/**
 * N23b: Rejects any attempt to set, change, delete (via `""`), or wipe (via `null`)
 * underscore-prefixed server-managed cart metadata keys (such as `_checkout_secret_hash`)
 * on Medusa's `/store/carts*` routes regardless of environment or BFF authentication.
 */
export function rejectUnderscoreCartMetadata(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const candidates: unknown[] = [
    req.body,
    (req as MedusaRequest & { validatedBody?: unknown }).validatedBody,
  ]

  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
      continue
    }
    const obj = candidate as Record<string, unknown>
    if (!Object.prototype.hasOwnProperty.call(obj, "metadata")) {
      continue
    }
    const meta = obj.metadata
    if (meta === null) {
      res.status(400).json({
        error: "Server-managed cart metadata keys cannot be cleared.",
      })
      return
    }
    if (typeof meta === "object" && !Array.isArray(meta)) {
      const hasUnderscoreKey = Object.keys(meta as Record<string, unknown>).some((k) =>
        k.startsWith("_")
      )
      if (hasUnderscoreKey) {
        res.status(400).json({
          error: "Server-managed cart metadata keys cannot be modified.",
        })
        return
      }
    }
  }

  next()
}

/**
 * Stream photo uploads to an isolated temporary file on disk instead of buffering
 * concurrent 20 MB uploads in Node heap memory. The route handler deletes the temp file in finally.
 */
const uploadMiddleware = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, tmpdir()),
    filename: (_req, _file, cb) =>
      cb(null, `pod-upload-tmp-${Date.now()}-${randomBytes(8).toString("hex")}`),
  }),
  limits: {
    fileSize: MAX_PHOTO_UPLOAD_BYTES,
    files: 1,
    fields: 8,
    fieldSize: 4096,
    parts: 9,
  },
}).single("file")

function enforceUploadRequestLimit(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  enforceStreamingBodyLimit(req, res, next, MAX_PHOTO_REQUEST_BYTES, "20 MB")
}

function handlePhotoMultipart(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  uploadMiddleware(
    req as unknown as Parameters<typeof uploadMiddleware>[0],
    res as unknown as Parameters<typeof uploadMiddleware>[1],
    (err: unknown) => {
      if (!err) {
        next()
        return
      }
      if (err instanceof multer.MulterError) {
        if (err.code === "LIMIT_FILE_SIZE" || err.code === "LIMIT_FIELD_VALUE") {
          res.status(413).json({ error: "Image exceeds the 20 MB upload limit." })
          return
        }
        if (err.code === "LIMIT_FILE_COUNT" || err.code === "LIMIT_PART_COUNT") {
          res.status(400).json({ error: "Only one image file may be uploaded per request." })
          return
        }
      }
      res.status(400).json({ error: "Invalid photo upload request." })
    }
  )
}

/**
 * Prevent a password reset token issued for email A from succeeding when the caller
 * explicitly supplies a different email B in the request body.
 */
function enforceResetPasswordEmailMatch(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>
  const suppliedEmail =
    typeof body.email === "string"
      ? body.email.trim().toLowerCase()
      : typeof body.entity_id === "string"
        ? body.entity_id.trim().toLowerCase()
        : ""

  if (!suppliedEmail) {
    next()
    return
  }

  const authHeader = req.headers.authorization
  const token =
    typeof authHeader === "string" && authHeader.toLowerCase().startsWith("bearer ")
      ? authHeader.slice(7).trim()
      : ""
  if (!token) {
    next()
    return
  }

  // Decode payload to pre-check email identity binding before Medusa consumes the single-use jti
  const parts = token.split(".")
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(
        Buffer.from(parts[1], "base64url").toString("utf8")
      ) as { entity_id?: unknown }
      if (
        typeof payload.entity_id === "string" &&
        payload.entity_id.trim().toLowerCase() !== suppliedEmail
      ) {
        res.status(401).json({
          message: "Reset token does not match the requested email address.",
        })
        return
      }
    } catch {
      // Let Medusa's signature verification reject malformed tokens
    }
  }
  next()
}

function captureRawWebhookBody(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const chunks: Buffer[] = []
  let total = 0
  let aborted = false

  req.on("data", (chunk: Buffer | string) => {
    if (aborted) return
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8")
    total += buf.length
    if (total > MAX_WEBHOOK_BYTES) {
      aborted = true
      res.status(413).json({ error: "Webhook payload exceeds 1 MB limit." })
      return
    }
    chunks.push(buf)
  })

  req.on("end", () => {
    if (aborted) return
    const raw = Buffer.concat(chunks)
    ;(req as MedusaRequest & { rawBody?: Buffer }).rawBody = raw
    try {
      req.body = raw.length > 0 ? JSON.parse(raw.toString("utf8")) : {}
    } catch {
      req.body = {}
    }
    next()
  })

  req.on("error", () => {
    if (aborted) return
    aborted = true
    res.status(400).json({ error: "Failed to read webhook payload." })
  })
}

function extractBodyEmail(req: MedusaRequest): string | null {
  const body = req.body as Record<string, unknown> | undefined
  if (!body || typeof body !== "object") return null
  const raw = body.email ?? body.identifier
  if (typeof raw !== "string") return null
  const normalized = raw.trim().toLowerCase()
  return normalized.includes("@") ? normalized : null
}

const searchRateLimit = createRateLimitMiddleware(DEFAULT_RATE_LIMITS.search)
const newsletterRateLimit = createRateLimitMiddleware(DEFAULT_RATE_LIMITS.newsletter, undefined, [
  { policy: DEFAULT_RATE_LIMITS.newsletterRecipient, extractKey: extractBodyEmail },
])
const emailPreferencesRateLimit = createRateLimitMiddleware(DEFAULT_RATE_LIMITS.emailPreferences)
const cartRecoveryRateLimit = createRateLimitMiddleware(DEFAULT_RATE_LIMITS.cartRecovery)
const uploadRateLimit = createRateLimitMiddleware(DEFAULT_RATE_LIMITS.upload)
const trackingRateLimit = createRateLimitMiddleware(DEFAULT_RATE_LIMITS.tracking)
const cartRateLimit = createRateLimitMiddleware(DEFAULT_RATE_LIMITS.cart)
const checkoutRateLimit = createRateLimitMiddleware(DEFAULT_RATE_LIMITS.checkout)
const reviewsRateLimit = createRateLimitMiddleware(DEFAULT_RATE_LIMITS.reviews, undefined, [
  { policy: DEFAULT_RATE_LIMITS.reviewsEmail, extractKey: extractBodyEmail },
])
const reviewsReadRateLimit = createRateLimitMiddleware(DEFAULT_RATE_LIMITS.reviewsRead)
const reviewsVoteRateLimit = createRateLimitMiddleware(DEFAULT_RATE_LIMITS.reviewsVote)
const supportTicketRateLimit = createRateLimitMiddleware(DEFAULT_RATE_LIMITS.supportIp, undefined, [
  { policy: DEFAULT_RATE_LIMITS.supportRecipient, extractKey: extractBodyEmail },
])
const eventsRateLimit = createRateLimitMiddleware(DEFAULT_RATE_LIMITS.events)
const authRateLimit = createRateLimitMiddleware(DEFAULT_RATE_LIMITS.auth, undefined, [
  { policy: DEFAULT_RATE_LIMITS.authEmail, extractKey: extractBodyEmail },
])
const adminAuthRateLimit = createRateLimitMiddleware(DEFAULT_RATE_LIMITS.adminAuth, undefined, [
  { policy: DEFAULT_RATE_LIMITS.adminAuthEmail, extractKey: extractBodyEmail },
])

/**
 * Product images are stored as storefront paths ("/img/..."). Medusa Admin shows them relative
 * to its own origin, so without this every thumbnail in Products and Orders is broken.
 */
export function redirectCatalogImageToStorefront(req: MedusaRequest, res: MedusaResponse) {
  res.redirect(302, `${resolveStoreUrl()}${req.originalUrl}`)
}

export default defineMiddlewares({
  routes: [
    {
      matcher: "/*",
      bodyParser: { sizeLimit: MAX_JSON_REQUEST_BYTES },
      middlewares: [applyBackendSecurityHeaders, enforceGeneralRequestLimit],
    },
    {
      matcher: "/img/*",
      method: "GET",
      middlewares: [redirectCatalogImageToStorefront],
    },
    {
      matcher: "/app*",
      middlewares: [enforceAdminAccessPolicy],
    },
    {
      matcher: "/admin*",
      middlewares: [enforceAdminAccessPolicy],
    },
    {
      matcher: "/auth/user*",
      middlewares: [enforceAdminAccessPolicy],
    },
    {
      matcher: "/auth/user*",
      method: "POST",
      middlewares: [adminAuthRateLimit],
    },
    {
      matcher: "/admin/fulfil/settings/pause",
      method: "POST",
      middlewares: [requireAdminRoles(["owner", "ops"])],
    },
    {
      matcher: "/admin/fulfil/suppliers/import",
      method: "POST",
      middlewares: [requireAdminRoles(["owner", "ops"])],
    },
    {
      matcher: "/admin/fulfil/orders/:id/cancel",
      method: "POST",
      middlewares: [requireAdminRoles(["owner", "ops"])],
    },
    {
      matcher: "/admin/fulfil/orders/:id/reroute",
      method: "POST",
      middlewares: [requireAdminRoles(["owner", "ops"])],
    },
    {
      matcher: "/admin/fulfil/orders/:id/retry",
      method: "POST",
      middlewares: [requireAdminRoles(["owner", "ops"])],
    },
    {
      matcher: "/admin/newsletter/export",
      method: "GET",
      middlewares: [requireAdminRoles(["owner"])],
    },
    {
      matcher: "/admin/pod/catalog/media",
      method: "POST",
      bodyParser: false,
      middlewares: [
        requireAdminRoles(["owner", "catalog"]),
        enforceUploadRequestLimit,
        handlePhotoMultipart,
      ],
    },
    {
      matcher: "/admin/pod/catalog*",
      middlewares: [requireAdminRoles(["owner", "catalog"])],
    },
    {
      matcher: "/store/pod*",
      middlewares: [enforceBffAuthForStorePod],
    },
    {
      matcher: "/store/pod/search*",
      middlewares: [searchRateLimit],
    },
    {
      matcher: "/store/pod/newsletter*",
      method: "POST",
      middlewares: [newsletterRateLimit],
    },
    {
      matcher: "/store/pod/email-preferences*",
      method: "POST",
      middlewares: [emailPreferencesRateLimit],
    },
    {
      matcher: "/store/pod/cart-recovery*",
      method: "POST",
      middlewares: [cartRecoveryRateLimit],
    },
    {
      matcher: "/store/pod/orders/track*",
      method: "POST",
      middlewares: [trackingRateLimit],
    },
    {
      matcher: "/store/pod/orders/cancel*",
      method: "POST",
      middlewares: [trackingRateLimit, authenticate("customer", ["bearer", "session"], { allowUnauthenticated: true })],
    },
    {
      matcher: "/store/pod/orders/:id",
      method: "GET",
      middlewares: [
        authenticate("customer", ["bearer", "session"], { allowUnauthenticated: true }),
      ],
    },
    {
      matcher: "/store/pod/carts*",
      middlewares: [cartRateLimit],
    },
    {
      matcher: "/store/carts*",
      middlewares: [enforceBffAuthForStorePod, rejectUnderscoreCartMetadata, cartRateLimit],
    },
    {
      matcher: "/store/pod/checkout/complete*",
      method: "POST",
      middlewares: [
        authenticate("customer", ["bearer", "session"], { allowUnauthenticated: true }),
      ],
    },
    {
      matcher: "/store/pod/checkout/contact-address*",
      method: "POST",
      middlewares: [
        authenticate("customer", ["bearer", "session"], { allowUnauthenticated: true }),
      ],
    },
    {
      matcher: "/store/pod/checkout*",
      middlewares: [checkoutRateLimit],
    },
    {
      matcher: "/store/pod/reviews",
      method: "GET",
      middlewares: [
        reviewsReadRateLimit,
        authenticate("customer", ["bearer", "session"], { allowUnauthenticated: true }),
      ],
    },
    {
      matcher: "/store/pod/products/:handle/reviews",
      method: "GET",
      middlewares: [reviewsReadRateLimit],
    },
    {
      matcher: "/store/pod/reviews/submit*",
      method: "POST",
      middlewares: [reviewsRateLimit],
    },
    {
      matcher: "/store/pod/reviews/check-eligibility*",
      method: "POST",
      middlewares: [
        reviewsRateLimit,
        authenticate("customer", ["bearer", "session"], { allowUnauthenticated: true }),
      ],
    },
    {
      matcher: "/store/pod/reviews/:id/helpful*",
      method: "POST",
      middlewares: [
        reviewsVoteRateLimit,
        authenticate("customer", ["bearer", "session"], { allowUnauthenticated: true }),
      ],
    },
    {
      matcher: "/store/pod/support/tickets*",
      method: "POST",
      middlewares: [supportTicketRateLimit],
    },
    {
      matcher: "/store/pod/events*",
      method: "POST",
      middlewares: [eventsRateLimit],
    },
    {
      matcher: "/auth/customer/*",
      method: "POST",
      middlewares: [authRateLimit],
    },
    {
      matcher: "/auth/:actor_type/:auth_provider/update",
      method: "POST",
      middlewares: [enforceResetPasswordEmailMatch],
    },
    {
      matcher: "/store/pod/account/orders*",
      method: "GET",
      middlewares: [authRateLimit, authenticate("customer", ["bearer", "session"])],
    },
    {
      matcher: "/store/pod/uploads",
      method: "POST",
      bodyParser: false,
      middlewares: [uploadRateLimit, enforceUploadRequestLimit, handlePhotoMultipart],
    },
    {
      matcher: "/webhooks/stripe",
      method: "POST",
      bodyParser: false,
      middlewares: [captureRawWebhookBody],
    },
    {
      matcher: "/webhooks/paypal",
      method: "POST",
      bodyParser: false,
      middlewares: [captureRawWebhookBody],
    },
    {
      matcher: "/webhooks/merchize",
      method: "POST",
      bodyParser: false,
      middlewares: [captureRawWebhookBody],
    },
  ],
})
