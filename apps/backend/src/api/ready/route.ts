import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import net from "node:net"
import { describeFileStorageMode } from "../../lib/file-storage-config"
import { checkMeilisearchHealth } from "../../lib/meilisearch"

interface DependencyCheck {
  ok: boolean
  latency_ms: number
  error?: string
}

async function checkPostgres(req: MedusaRequest): Promise<DependencyCheck> {
  const start = Date.now()
  try {
    const pg = req.scope.resolve(ContainerRegistrationKeys.PG_CONNECTION) as {
      raw: (sql: string) => Promise<unknown>
    }
    await pg.raw("SELECT 1")
    return { ok: true, latency_ms: Date.now() - start }
  } catch (err) {
    return {
      ok: false,
      latency_ms: Date.now() - start,
      error: err instanceof Error ? err.message : "postgres check failed",
    }
  }
}

async function checkRedis(redisUrlRaw: string, timeoutMs = 2500): Promise<DependencyCheck> {
  const start = Date.now()
  let parsed: URL
  try {
    parsed = new URL(redisUrlRaw)
  } catch {
    return { ok: false, latency_ms: Date.now() - start, error: "invalid REDIS_URL" }
  }

  const host = parsed.hostname || "127.0.0.1"
  const port = Number(parsed.port || "6379")
  const password = parsed.password ? decodeURIComponent(parsed.password) : ""

  return new Promise((resolveCheck) => {
    let settled = false
    const done = (result: DependencyCheck) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolveCheck(result)
    }

    const socket = net.createConnection({ host, port })
    socket.setTimeout(timeoutMs)

    let buffer = ""
    let authed = !password

    socket.on("connect", () => {
      if (password) {
        const len = Buffer.byteLength(password, "utf8")
        socket.write(`*2\r\n$4\r\nAUTH\r\n$${len}\r\n${password}\r\n`)
      } else {
        socket.write("*1\r\n$4\r\nPING\r\n")
      }
    })

    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8")
      if (!authed) {
        if (buffer.includes("+OK\r\n")) {
          authed = true
          buffer = ""
          socket.write("*1\r\n$4\r\nPING\r\n")
        } else if (buffer.startsWith("-")) {
          done({ ok: false, latency_ms: Date.now() - start, error: "redis auth failed" })
        }
        return
      }
      if (buffer.includes("+PONG\r\n")) {
        done({ ok: true, latency_ms: Date.now() - start })
      } else if (buffer.startsWith("-")) {
        done({ ok: false, latency_ms: Date.now() - start, error: "redis ping failed" })
      }
    })

    socket.on("timeout", () => {
      done({ ok: false, latency_ms: Date.now() - start, error: "redis timeout" })
    })

    socket.on("error", (err) => {
      done({
        ok: false,
        latency_ms: Date.now() - start,
        error: err.message || "redis connection error",
      })
    })
  })
}

export interface ReadyResponseBody {
  ok: boolean
  status: "ready" | "not_ready"
  checks: { db: boolean; redis: boolean; search: boolean }
}

/**
 * Public readiness body: booleans only. Error text, latency, storage and worker mode stay in
 * the server log, because `/backend/ready` is reachable from the internet for uptime checks.
 */
export function buildPublicReadyBody(checks: {
  postgres: DependencyCheck
  redis: DependencyCheck
  meilisearch: DependencyCheck
}): ReadyResponseBody {
  const ok = checks.postgres.ok && checks.redis.ok && checks.meilisearch.ok
  return {
    ok,
    status: ok ? "ready" : "not_ready",
    checks: { db: checks.postgres.ok, redis: checks.redis.ok, search: checks.meilisearch.ok },
  }
}

function logReadyFailures(
  req: MedusaRequest,
  checks: { postgres: DependencyCheck; redis: DependencyCheck; meilisearch: DependencyCheck }
): void {
  const failed = Object.entries(checks).filter(([, c]) => !c.ok)
  if (failed.length === 0) return
  const storage = describeFileStorageMode(process.env)
  const message = `[ready] not ready (worker_mode=${process.env.MEDUSA_WORKER_MODE || "shared"} storage=${
    storage.provider
  }): ${failed.map(([name, c]) => `${name}: ${c.error || "failed"} (${c.latency_ms}ms)`).join("; ")}`
  try {
    const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER) as { warn: (m: string) => void }
    logger.warn(message)
  } catch {
    console.warn(message)
  }
}

/**
 * Readiness endpoint outside `/store` (no publishable API key required).
 * Checks live Postgres, Redis, and Meilisearch connectivity.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const redisUrl = process.env.REDIS_URL || "redis://127.0.0.1:56379"
  const meiliStart = Date.now()

  const [postgres, redis, meiliResult] = await Promise.all([
    checkPostgres(req),
    checkRedis(redisUrl),
    checkMeilisearchHealth(2500),
  ])

  const meilisearch: DependencyCheck = {
    ok: meiliResult.ok,
    latency_ms: Date.now() - meiliStart,
    ...(meiliResult.error ? { error: meiliResult.error } : {}),
  }

  const checks = { postgres, redis, meilisearch }
  logReadyFailures(req, checks)
  const body = buildPublicReadyBody(checks)

  res.setHeader("Cache-Control", "no-store")
  res.status(body.ok ? 200 : 503).json(body)
}
