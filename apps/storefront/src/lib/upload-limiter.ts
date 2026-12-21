export interface UploadLimiterConfig {
  maxConcurrency: number
  maxPerAddress: number
  windowMs: number
  maxTrackedAddresses?: number
}

export type UploadAcquireResult =
  | {
      ok: true
      inFlight: number
      remainingForAddress: number
      release: () => void
    }
  | {
      ok: false
      reason: "concurrency_limit" | "rate_limit"
      retryAfterSec: number
      inFlight: number
    }

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback
  const n = Number.parseInt(raw.trim(), 10)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

export function getDefaultUploadLimiterConfig(
  env: Record<string, string | undefined> = process.env
): UploadLimiterConfig {
  return {
    maxConcurrency: parsePositiveInt(env.STOREFRONT_UPLOAD_MAX_CONCURRENCY, 4),
    maxPerAddress: parsePositiveInt(env.STOREFRONT_UPLOAD_RATE_MAX, 15),
    windowMs: parsePositiveInt(env.STOREFRONT_UPLOAD_WINDOW_MS, 60_000),
    maxTrackedAddresses: 10_000,
  }
}

export class StorefrontUploadLimiter {
  private inFlight = 0
  private readonly buckets = new Map<string, { count: number; resetAt: number }>()
  private config: UploadLimiterConfig

  constructor(config?: Partial<UploadLimiterConfig>) {
    const defaults = getDefaultUploadLimiterConfig()
    this.config = { ...defaults, ...(config || {}) }
  }

  configure(patch: Partial<UploadLimiterConfig>): void {
    this.config = { ...this.config, ...patch }
  }

  reset(): void {
    this.inFlight = 0
    this.buckets.clear()
  }

  getStats(): { inFlight: number; trackedAddresses: number; config: UploadLimiterConfig } {
    return {
      inFlight: this.inFlight,
      trackedAddresses: this.buckets.size,
      config: { ...this.config },
    }
  }

  private pruneExpired(nowMs: number): void {
    const maxSize = this.config.maxTrackedAddresses ?? 10_000
    if (this.buckets.size < maxSize) return
    for (const [key, entry] of this.buckets) {
      if (entry.resetAt <= nowMs) {
        this.buckets.delete(key)
      }
    }
    if (this.buckets.size >= maxSize) {
      // Evict oldest entries if still at cap
      let toDrop = this.buckets.size - Math.floor(maxSize * 0.8)
      for (const key of this.buckets.keys()) {
        if (toDrop <= 0) break
        this.buckets.delete(key)
        toDrop -= 1
      }
    }
  }

  tryAcquire(address: string, nowMs = Date.now()): UploadAcquireResult {
    // 1. Small global concurrency ceiling checked BEFORE reading body
    if (this.inFlight >= this.config.maxConcurrency) {
      return {
        ok: false,
        reason: "concurrency_limit",
        retryAfterSec: 2,
        inFlight: this.inFlight,
      }
    }

    // 2. Per-address rate limit checked BEFORE reading body
    this.pruneExpired(nowMs)
    const key = address.trim() || "unknown"
    const existing = this.buckets.get(key)
    let bucket: { count: number; resetAt: number }
    if (!existing || existing.resetAt <= nowMs) {
      bucket = { count: 0, resetAt: nowMs + this.config.windowMs }
      this.buckets.set(key, bucket)
    } else {
      bucket = existing
    }

    if (bucket.count >= this.config.maxPerAddress) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - nowMs) / 1000))
      return {
        ok: false,
        reason: "rate_limit",
        retryAfterSec,
        inFlight: this.inFlight,
      }
    }

    bucket.count += 1
    this.inFlight += 1
    let released = false

    return {
      ok: true,
      inFlight: this.inFlight,
      remainingForAddress: Math.max(0, this.config.maxPerAddress - bucket.count),
      release: () => {
        if (released) return
        released = true
        this.inFlight = Math.max(0, this.inFlight - 1)
      },
    }
  }
}

export const storefrontUploadLimiter = new StorefrontUploadLimiter()

/**
 * Wraps an incoming request ReadableStream in a zero-buffering pass-through byte limiter.
 * Rejects immediately mid-stream if cumulative bytes exceed `maxBytes`.
 */
export function createBoundedPassThroughStream(
  source: ReadableStream<Uint8Array>,
  maxBytes: number,
  onLimitExceeded: () => void,
  signal?: AbortSignal
): ReadableStream<Uint8Array> {
  const reader = source.getReader()
  let totalBytes = 0
  let exceeded = false
  let aborted = false
  let activeController: ReadableStreamDefaultController<Uint8Array> | null = null

  const handleAbort = () => {
    aborted = true
    void reader.cancel("aborted").catch(() => {})
    if (activeController) {
      try {
        activeController.error(new DOMException("Upload aborted", "AbortError"))
      } catch {
        // stream already closed or errored
      }
      activeController = null
    }
  }

  if (signal) {
    if (signal.aborted) {
      handleAbort()
    } else {
      signal.addEventListener("abort", handleAbort, { once: true })
    }
  }

  const cleanupSignal = () => {
    if (signal) {
      signal.removeEventListener("abort", handleAbort)
    }
    activeController = null
  }

  return new ReadableStream<Uint8Array>({
    start(controller) {
      activeController = controller
      if (aborted) {
        try {
          controller.error(new DOMException("Upload aborted", "AbortError"))
        } catch {
          // ignore
        }
        activeController = null
      }
    },
    async pull(controller) {
      if (exceeded || aborted) return
      const { done, value } = await reader.read()
      if (aborted) return
      if (done) {
        cleanupSignal()
        controller.close()
        return
      }
      if (!value || value.byteLength === 0) {
        return
      }
      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        exceeded = true
        cleanupSignal()
        onLimitExceeded()
        await reader.cancel().catch(() => {})
        controller.error(new Error("UPLOAD_STREAM_LIMIT_EXCEEDED"))
        return
      }
      controller.enqueue(value)
    },
    async cancel(reason) {
      cleanupSignal()
      await reader.cancel(reason).catch(() => {})
    },
  })
}
