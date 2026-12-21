import Redis, { type RedisOptions } from "ioredis"

export const DEFAULT_REDIS_COMMAND_TIMEOUT_MS = 1500
export const DEFAULT_REDIS_CONNECT_TIMEOUT_MS = 2000

const LUA_INCR_WITH_EXPIRY = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
  return {current, tonumber(ARGV[1])}
end
local ttl = redis.call("PTTL", KEYS[1])
if ttl < 0 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {current, ttl}
`

export interface LimiterRedisAdapter {
  atomicIncrWithExpiry(key: string, windowMs: number): Promise<{ count: number; pttlMs: number }>
  setIfAbsentWithExpiry(key: string, value: string, ttlMs: number): Promise<boolean>
  close(): Promise<void>
}

export interface SharedRedisClientOptions {
  commandTimeoutMs?: number
  connectTimeoutMs?: number
}

/**
 * Creates an `ioredis` client configured specifically for rate limiting and dedup:
 * - `enableOfflineQueue: false` so limiter commands fail fast during outages instead of queuing unboundedly
 * - `enableReadyCheck: true` so AUTH + SELECT finish before any command runs (N04)
 * - Short `commandTimeout` and `connectTimeout`
 * - Automatic reconnect with bounded backoff across Redis restarts
 */
export function createLimiterIoredisClient(
  redisUrl: string,
  options: SharedRedisClientOptions = {}
): Redis {
  const commandTimeout = options.commandTimeoutMs ?? DEFAULT_REDIS_COMMAND_TIMEOUT_MS
  const connectTimeout = options.connectTimeoutMs ?? DEFAULT_REDIS_CONNECT_TIMEOUT_MS

  const opts: RedisOptions = {
    enableOfflineQueue: false,
    enableReadyCheck: true,
    commandTimeout,
    connectTimeout,
    maxRetriesPerRequest: 1,
    retryStrategy(times) {
      return Math.min(50 * times, 500)
    },
  }

  const client = new Redis(redisUrl, opts)
  // Prevent unhandled error events from crashing the process during Redis restarts
  client.on("error", () => {})
  return client
}

export class IoredisLimiterAdapter implements LimiterRedisAdapter {
  readonly client: Redis
  private readonly ownsClient: boolean

  constructor(client: Redis, ownsClient = false) {
    this.client = client
    this.ownsClient = ownsClient
  }

  async atomicIncrWithExpiry(
    key: string,
    windowMs: number
  ): Promise<{ count: number; pttlMs: number }> {
    const ttlArg = String(Math.max(1, Math.floor(windowMs)))
    const res = await this.client.eval(LUA_INCR_WITH_EXPIRY, 1, key, ttlArg)
    if (!Array.isArray(res) || res.length < 2) {
      throw new Error("Unexpected Redis rate-limit Lua response")
    }
    const count = Number(res[0])
    const pttlMs = Number(res[1])
    if (!Number.isFinite(count) || !Number.isFinite(pttlMs)) {
      throw new Error("Non-numeric Redis rate-limit response")
    }
    return { count, pttlMs }
  }

  async setIfAbsentWithExpiry(key: string, value: string, ttlMs: number): Promise<boolean> {
    const px = Math.max(1, Math.floor(ttlMs))
    const res = await this.client.set(key, value, "PX", px, "NX")
    return res === "OK"
  }

  async close(): Promise<void> {
    if (!this.ownsClient) return
    try {
      await this.client.quit()
    } catch {
      this.client.disconnect()
    }
  }
}

const sharedClients = new Map<string, IoredisLimiterAdapter>()

/**
 * Returns the single shared `ioredis` limiter connection for a given `redisUrl`.
 * Shared across all rate-limit buckets and helpful-vote dedup so the process keeps
 * one persistent connection instead of opening a socket per store.
 */
export function getSharedRedisLimiter(
  redisUrl = process.env.REDIS_URL || "redis://127.0.0.1:56379",
  options: SharedRedisClientOptions = {}
): IoredisLimiterAdapter {
  const key = `${redisUrl}::${options.commandTimeoutMs ?? DEFAULT_REDIS_COMMAND_TIMEOUT_MS}`
  const existing = sharedClients.get(key)
  if (existing) return existing
  const client = createLimiterIoredisClient(redisUrl, options)
  const adapter = new IoredisLimiterAdapter(client, true)
  sharedClients.set(key, adapter)
  return adapter
}

export async function closeAllSharedRedisLimiters(): Promise<void> {
  const adapters = [...sharedClients.values()]
  sharedClients.clear()
  for (const adapter of adapters) {
    await adapter.close().catch(() => {})
  }
}
