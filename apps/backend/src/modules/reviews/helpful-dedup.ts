import { createHash } from "node:crypto"
import { normalizeIpAddress } from "../../lib/client-ip"
import {
  getSharedRedisLimiter,
  type LimiterRedisAdapter,
} from "../../lib/redis-store"

export const HELPFUL_IP_DEDUP_TTL_MS = 24 * 60 * 60 * 1000 // 24 hours

export interface HelpfulDedupStore {
  claimOnce(key: string, ttlMs: number, nowMs?: number): Promise<boolean>
  reset?(): void
}

export class MemoryHelpfulDedupStore implements HelpfulDedupStore {
  private readonly entries = new Map<string, number>()
  private readonly maxKeys: number

  constructor(maxKeys = 50_000) {
    this.maxKeys = maxKeys
  }

  async claimOnce(key: string, ttlMs: number, nowMs = Date.now()): Promise<boolean> {
    const exp = this.entries.get(key)
    if (exp !== undefined && exp > nowMs) {
      return false
    }
    if (this.entries.size >= this.maxKeys) {
      for (const [k, v] of this.entries) {
        if (v <= nowMs) this.entries.delete(k)
      }
      if (this.entries.size >= this.maxKeys) {
        const oldest = this.entries.keys().next().value
        if (oldest !== undefined) this.entries.delete(oldest)
      }
    }
    this.entries.set(key, nowMs + ttlMs)
    return true
  }

  reset(): void {
    this.entries.clear()
  }
}

export class RedisHelpfulDedupStore implements HelpfulDedupStore {
  private readonly redis: Pick<LimiterRedisAdapter, "setIfAbsentWithExpiry">
  private readonly fallback: MemoryHelpfulDedupStore
  private readonly keyPrefix: string
  private readonly failClosed: boolean

  constructor(options: {
    redisUrl?: string
    redisClient?: Pick<LimiterRedisAdapter, "setIfAbsentWithExpiry">
    fallback?: MemoryHelpfulDedupStore
    keyPrefix?: string
    failClosed?: boolean
  } = {}) {
    this.redis =
      options.redisClient ??
      getSharedRedisLimiter(options.redisUrl || process.env.REDIS_URL || "redis://127.0.0.1:56379")
    this.fallback = options.fallback ?? new MemoryHelpfulDedupStore()
    this.keyPrefix = options.keyPrefix ?? "pod:helpful:v1:"
    this.failClosed =
      options.failClosed ?? (process.env.NODE_ENV || "").trim().toLowerCase() === "production"
  }

  async claimOnce(key: string, ttlMs: number, nowMs = Date.now()): Promise<boolean> {
    const redisKey = `${this.keyPrefix}${key}`
    try {
      return await this.redis.setIfAbsentWithExpiry(redisKey, "1", ttlMs)
    } catch {
      if (this.failClosed) {
        // Fail closed in production so anonymous votes cannot bypass daily IP dedup
        return false
      }
      return this.fallback.claimOnce(key, ttlMs, nowMs)
    }
  }

  reset(): void {
    this.fallback.reset()
  }
}

export function hashAnonymousHelpfulVoteKey(ipAddress: string, reviewId: string): string {
  const normIp = normalizeIpAddress(ipAddress) || ipAddress.trim().toLowerCase() || "unknown"
  const cleanReview = reviewId.trim()
  return createHash("sha256")
    .update(`helpful-anon-ip:v1:${normIp}:${cleanReview}`, "utf8")
    .digest("hex")
}

let sharedDedupStore: HelpfulDedupStore | null = null

export function getHelpfulDedupStore(): HelpfulDedupStore {
  if (!sharedDedupStore) {
    if (process.env.VITEST === "true") {
      sharedDedupStore = new MemoryHelpfulDedupStore()
    } else {
      sharedDedupStore = new RedisHelpfulDedupStore()
    }
  }
  return sharedDedupStore
}

export function setHelpfulDedupStoreForTesting(store: HelpfulDedupStore | null): void {
  sharedDedupStore = store
}

/**
 * Claims the 24-hour anonymous vote slot for `(ipAddress, reviewId)` in Redis.
 * Returns `true` if this is the first anonymous vote from this address for this
 * review in the past 24 hours; `false` if already voted (regardless of cookie).
 */
export async function claimAnonymousHelpfulVoteByIp(
  reviewId: string,
  ipAddress: string,
  options: { store?: HelpfulDedupStore; ttlMs?: number; nowMs?: number } = {}
): Promise<boolean> {
  const key = hashAnonymousHelpfulVoteKey(ipAddress, reviewId)
  const store = options.store ?? getHelpfulDedupStore()
  const ttlMs = options.ttlMs ?? HELPFUL_IP_DEDUP_TTL_MS
  return store.claimOnce(key, ttlMs, options.nowMs)
}
