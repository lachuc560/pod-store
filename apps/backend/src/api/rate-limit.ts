import { createHash } from "node:crypto"
import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { clientIp } from "../lib/client-ip"
import {
  getSharedRedisLimiter,
  type LimiterRedisAdapter,
} from "../lib/redis-store"

export interface RateLimitPolicy {
  bucket: string
  windowMs: number
  max: number
}

export interface RateLimitDecision {
  allowed: boolean
  limit: number
  remaining: number
  resetAtMs: number
  retryAfterSeconds: number
}

export interface RateLimitStore {
  hit(key: string, windowMs: number, nowMs?: number): Promise<{ count: number; resetAtMs: number }>
  reset?(): void
}

export class RateLimitBackendUnavailableError extends Error {
  readonly status = 503
  constructor(message = "Rate limiter unavailable. Please try again shortly.") {
    super(message)
    this.name = "RateLimitBackendUnavailableError"
  }
}

/**
 * Sliding/fixed-window in-memory store with bounded eviction (dev fallback & unit tests).
 */
export class MemoryRateLimitStore implements RateLimitStore {
  private entries = new Map<string, { count: number; resetAtMs: number }>()
  private readonly maxKeys: number

  constructor(maxKeys = 10000) {
    this.maxKeys = maxKeys
  }

  async hit(
    key: string,
    windowMs: number,
    nowMs = Date.now()
  ): Promise<{ count: number; resetAtMs: number }> {
    const existing = this.entries.get(key)
    if (!existing || existing.resetAtMs <= nowMs) {
      if (this.entries.size >= this.maxKeys) {
        for (const [k, v] of this.entries) {
          if (v.resetAtMs <= nowMs) this.entries.delete(k)
        }
        if (this.entries.size >= this.maxKeys) {
          const oldestKey = this.entries.keys().next().value
          if (oldestKey !== undefined) this.entries.delete(oldestKey)
        }
      }
      const next = { count: 1, resetAtMs: nowMs + windowMs }
      this.entries.set(key, next)
      return next
    }
    existing.count += 1
    return existing
  }

  reset(): void {
    this.entries.clear()
  }
}

/**
 * Redis-backed atomic rate limit store using Lua INCR + PEXPIRE + PTTL.
 * - In production (failClosed=true), a Redis error refuses the limited request (throws RateLimitBackendUnavailableError -> 503).
 * - In development/test (failClosed=false), falls back to in-memory store when Redis is unreachable.
 */
export class RedisRateLimitStore implements RateLimitStore {
  private readonly redis: Pick<LimiterRedisAdapter, "atomicIncrWithExpiry">
  private readonly fallback: MemoryRateLimitStore
  private readonly keyPrefix: string
  private readonly failClosed: boolean

  constructor(options: {
    redisUrl?: string
    redisClient?: Pick<LimiterRedisAdapter, "atomicIncrWithExpiry">
    fallback?: MemoryRateLimitStore
    keyPrefix?: string
    failClosed?: boolean
  }) {
    this.redis =
      options.redisClient ??
      getSharedRedisLimiter(options.redisUrl || process.env.REDIS_URL || "redis://127.0.0.1:56379")
    this.fallback = options.fallback ?? new MemoryRateLimitStore()
    this.keyPrefix = options.keyPrefix ?? "pod:rl:"
    this.failClosed =
      options.failClosed ?? (process.env.NODE_ENV || "").trim().toLowerCase() === "production"
  }

  async hit(
    key: string,
    windowMs: number,
    nowMs = Date.now()
  ): Promise<{ count: number; resetAtMs: number }> {
    const redisKey = `${this.keyPrefix}${key}`
    try {
      const { count, pttlMs } = await this.redis.atomicIncrWithExpiry(redisKey, windowMs)
      return {
        count,
        resetAtMs: nowMs + (pttlMs > 0 ? pttlMs : windowMs),
      }
    } catch {
      if (this.failClosed) {
        throw new RateLimitBackendUnavailableError()
      }
      return this.fallback.hit(key, windowMs, nowMs)
    }
  }

  reset(): void {
    this.fallback.reset()
  }
}

/**
 * Canonical client IP key using trusted-proxy-aware clientIp(req).
 */
export function extractClientKey(req: MedusaRequest): string {
  return clientIp(req)
}

export function hashRateLimitIdentity(raw: string): string {
  return createHash("sha256").update(raw.trim().toLowerCase(), "utf8").digest("hex").slice(0, 32)
}

export const DEFAULT_RATE_LIMITS: Record<string, RateLimitPolicy> = {
  search: { bucket: "search", windowMs: 60_000, max: 180 },
  newsletter: { bucket: "newsletter", windowMs: 60_000, max: 15 },
  newsletterRecipient: { bucket: "newsletter-recipient", windowMs: 15 * 60_000, max: 10 },
  // Mailbox providers send one-click unsubscribes from shared addresses, so this is generous.
  emailPreferences: { bucket: "email-preferences", windowMs: 60_000, max: 120 },
  cartRecovery: { bucket: "cart-recovery", windowMs: 60_000, max: 20 },
  upload: { bucket: "upload", windowMs: 60_000, max: 30 },
  tracking: { bucket: "tracking", windowMs: 60_000, max: 20 },
  cart: { bucket: "cart", windowMs: 60_000, max: 120 },
  checkout: { bucket: "checkout", windowMs: 60_000, max: 60 },
  reviews: { bucket: "reviews", windowMs: 60_000, max: 15 },
  reviewsRead: { bucket: "reviews-read", windowMs: 60_000, max: 120 },
  reviewsVote: { bucket: "reviews-vote", windowMs: 60_000, max: 20 },
  reviewsEmail: { bucket: "reviews-email", windowMs: 15 * 60_000, max: 8 },
  supportIp: { bucket: "support-ip", windowMs: 15 * 60_000, max: 10 },
  supportRecipient: { bucket: "support-recipient", windowMs: 60 * 60_000, max: 5 },
  events: { bucket: "events", windowMs: 60_000, max: 240 },
  auth: { bucket: "auth", windowMs: 60_000, max: 25 },
  authEmail: { bucket: "auth-email", windowMs: 15 * 60_000, max: 15 },
  adminAuth: { bucket: "admin-auth", windowMs: 15 * 60_000, max: 10 },
  adminAuthEmail: { bucket: "admin-auth-email", windowMs: 15 * 60_000, max: 8 },
}

const memoryFallbackStore = new MemoryRateLimitStore()
let activeSharedStore: RateLimitStore | null = null

export function getSharedRateLimitStore(): RateLimitStore {
  if (!activeSharedStore) {
    const redisUrl = process.env.REDIS_URL?.trim()
    const isProd = (process.env.NODE_ENV || "").trim().toLowerCase() === "production"
    if (redisUrl || isProd) {
      activeSharedStore = new RedisRateLimitStore({
        redisUrl: redisUrl || "redis://127.0.0.1:56379",
        fallback: memoryFallbackStore,
        failClosed: isProd,
      })
    } else {
      activeSharedStore = memoryFallbackStore
    }
  }
  return activeSharedStore
}

export function setSharedRateLimitStoreForTests(store: RateLimitStore | null): void {
  activeSharedStore = store
}

export async function evaluateRateLimit(
  store: RateLimitStore,
  policy: RateLimitPolicy,
  clientKey: string,
  nowMs = Date.now()
): Promise<RateLimitDecision> {
  const key = `${policy.bucket}:${clientKey}`
  const { count, resetAtMs } = await store.hit(key, policy.windowMs, nowMs)
  const remaining = Math.max(0, policy.max - count)
  const retryAfterSeconds = Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000))
  return {
    allowed: count <= policy.max,
    limit: policy.max,
    remaining,
    resetAtMs,
    retryAfterSeconds,
  }
}

export interface SecondaryRateLimitRule {
  policy: RateLimitPolicy
  extractKey: (req: MedusaRequest) => string | null
}

/**
 * Shared rate-limit middleware factory supporting primary IP limit plus optional
 * per-account-email or per-recipient-email limits.
 */
export function createRateLimitMiddleware(
  policy: RateLimitPolicy,
  storeOverride?: RateLimitStore,
  secondaryRules: SecondaryRateLimitRule[] = []
) {
  return async function rateLimitMiddleware(
    req: MedusaRequest,
    res: MedusaResponse,
    next: MedusaNextFunction
  ) {
    const store = storeOverride ?? getSharedRateLimitStore()
    try {
      const ipKey = extractClientKey(req)
      const decision = await evaluateRateLimit(store, policy, ipKey)

      res.setHeader("X-RateLimit-Limit", String(decision.limit))
      res.setHeader("X-RateLimit-Remaining", String(decision.remaining))
      res.setHeader("X-RateLimit-Reset", String(Math.ceil(decision.resetAtMs / 1000)))

      if (!decision.allowed) {
        res.setHeader("Retry-After", String(decision.retryAfterSeconds))
        res.status(429).json({
          error: "Too many requests. Please wait a moment and try again.",
          retry_after_seconds: decision.retryAfterSeconds,
        })
        return
      }

      for (const rule of secondaryRules) {
        const rawKey = rule.extractKey(req)
        if (!rawKey) continue
        const secDecision = await evaluateRateLimit(
          store,
          rule.policy,
          hashRateLimitIdentity(rawKey)
        )
        if (!secDecision.allowed) {
          res.setHeader("Retry-After", String(secDecision.retryAfterSeconds))
          res.status(429).json({
            error: "Too many requests for this email address. Please wait and try again.",
            retry_after_seconds: secDecision.retryAfterSeconds,
          })
          return
        }
      }

      next()
    } catch (err) {
      if (err instanceof RateLimitBackendUnavailableError) {
        res.status(503).json({
          error: "Service temporarily busy. Please try again in a moment.",
        })
        return
      }
      next(err)
    }
  }
}
