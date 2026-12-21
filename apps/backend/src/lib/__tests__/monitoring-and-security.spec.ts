import { afterEach, describe, expect, it } from "vitest"
import {
  type ErrorReporter,
  getErrorReporter,
  NoopErrorReporter,
  setErrorReporter,
  StructuredLogErrorReporter,
} from "../error-reporter"
import { createStructuredLogger, formatStructuredLog } from "../logger"
import { getMeiliConfig } from "../meilisearch"

afterEach(() => {
  setErrorReporter(null)
})

describe("Monitoring, structured logging, error reporting, and Meilisearch key separation (T08 items 2 & 7)", () => {
  it("emits structured JSON logs and redacts sensitive fields", () => {
    const lines: string[] = []
    const logger = createStructuredLogger("checkout", {
      env: { NODE_ENV: "production", LOG_LEVEL: "info" },
      write: (line) => lines.push(line),
    })

    logger.debug("should be filtered at info level")
    logger.info("order placed", {
      orderId: "ord_123",
      authorization: "Bearer super_secret_token",
      stripeApiKey: "hidden",
      nested: { password: "secret", safe: "ok" },
    })

    expect(lines).toHaveLength(1)
    const parsed = JSON.parse(lines[0]) as Record<string, unknown>
    expect(parsed.level).toBe("info")
    expect(parsed.scope).toBe("checkout")
    expect(parsed.service).toBe("pod-store-backend")
    expect(parsed.orderId).toBe("ord_123")
    expect(parsed.authorization).toBe("[redacted]")
    expect((parsed.nested as Record<string, unknown>).password).toBe("[redacted]")
    expect((parsed.nested as Record<string, unknown>).safe).toBe("ok")
  })

  it("defaults error reporting to disabled NoopErrorReporter with no vendor enabled", async () => {
    const reporter = getErrorReporter({})
    expect(reporter).toBeInstanceOf(NoopErrorReporter)
    expect(reporter.enabled).toBe(false)
    expect(reporter.name).toBe("none")
    reporter.captureException(new Error("boom"))
    reporter.captureMessage("hello")
    await expect(reporter.flush()).resolves.toBeUndefined()
  })

  it("supports structured log mode and custom reporter injection behind the interface", () => {
    const logReporter = getErrorReporter({ ERROR_REPORTER: "log" })
    expect(logReporter).toBeInstanceOf(StructuredLogErrorReporter)
    expect(logReporter.enabled).toBe(true)

    const captured: string[] = []
    const custom: ErrorReporter = {
      name: "custom-test",
      enabled: true,
      captureException: (err) => captured.push(err instanceof Error ? err.message : String(err)),
      captureMessage: (msg) => captured.push(msg),
      flush: async () => {},
    }
    setErrorReporter(custom)
    getErrorReporter().captureException(new Error("db failure"))
    expect(captured).toEqual(["db failure"])
  })

  it("uses MEILI_SEARCH_KEY for search queries and MEILI_INDEX_KEY for indexing in production", () => {
    const prodEnv = {
      NODE_ENV: "production",
      MEILI_HOST: "http://meilisearch:7700",
      MEILI_MASTER_KEY: "master_key_123456789012345678901234",
      MEILI_INDEX_KEY: "index_key_1234567890123456789012345",
      MEILI_SEARCH_KEY: "search_key_123456789012345678901234",
    }

    expect(getMeiliConfig("search", prodEnv).apiKey).toBe(prodEnv.MEILI_SEARCH_KEY)
    expect(getMeiliConfig("index", prodEnv).apiKey).toBe(prodEnv.MEILI_INDEX_KEY)

    // In production, missing MEILI_SEARCH_KEY throws rather than silently falling back to master key
    expect(() =>
      getMeiliConfig("search", { ...prodEnv, MEILI_SEARCH_KEY: "" })
    ).toThrow(/MEILI_SEARCH_KEY environment variable is required in production/)
  })

  it("formats structured log entries with ISO timestamp", () => {
    const entry = formatStructuredLog("warn", "high latency", { ms: 900 })
    expect(entry.level).toBe("warn")
    expect(entry.ms).toBe(900)
    expect(Number.isNaN(Date.parse(entry.timestamp))).toBe(false)
  })
})
