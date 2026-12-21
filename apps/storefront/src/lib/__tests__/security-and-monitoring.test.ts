import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  type ErrorReporter,
  getErrorReporter,
  NoopErrorReporter,
  setErrorReporter,
  StructuredLogErrorReporter,
} from "../error-reporter"
import { createStructuredLogger } from "../logger"
import { buildStorefrontCsp, buildStorefrontSecurityHeaders } from "../security-headers"

afterEach(() => {
  setErrorReporter(null)
})

describe("Storefront security headers and monitoring (T08 items 6 & 7)", () => {
  it("builds a strict CSP without unsafe-inline or unsafe-eval in script-src for production", () => {
    const nonce = "dGVzdC1ub25jZQ=="
    const csp = buildStorefrontCsp(nonce, {
      isDev: false,
      isHttps: true,
      mediaOrigin: "https://cdn.example.com",
    })

    const directives = Object.fromEntries(
      csp.split(";").map((d) => {
        const trimmed = d.trim()
        const idx = trimmed.indexOf(" ")
        return idx === -1 ? [trimmed, ""] : [trimmed.slice(0, idx), trimmed.slice(idx + 1)]
      })
    )

    expect(directives["script-src"]).toContain(`'nonce-${nonce}'`)
    expect(directives["script-src"]).toContain("'strict-dynamic'")
    expect(directives["script-src"]).not.toContain("'unsafe-inline'")
    expect(directives["script-src"]).not.toContain("'unsafe-eval'")
    expect(directives["object-src"]).toBe("'none'")
    expect(directives["frame-ancestors"]).toBe("'none'")
    expect(directives["img-src"]).toContain("https://cdn.example.com")
    expect(csp).toContain("upgrade-insecure-requests")
  })

  it("sets HSTS, frame, content-type, referrer, and permissions headers on HTTPS", () => {
    const headers = buildStorefrontSecurityHeaders("abc123", { isDev: false, isHttps: true })
    expect(headers["Strict-Transport-Security"]).toContain("max-age=")
    expect(headers["X-Frame-Options"]).toBe("DENY")
    expect(headers["X-Content-Type-Options"]).toBe("nosniff")
    expect(headers["Referrer-Policy"]).toBe("strict-origin-when-cross-origin")
    expect(headers["Permissions-Policy"]).toContain("https://js.stripe.com")
    expect(headers["Permissions-Policy"]).toContain("https://pay.google.com")

    const caddyfile = readFileSync(
      resolve(__dirname, "../../../../../infra/Caddyfile"),
      "utf8"
    )
    expect(caddyfile).toContain("?Permissions-Policy")
  })

  it("emits redacted structured JSON logs and defaults to disabled NoopErrorReporter", () => {
    const lines: string[] = []
    const logger = createStructuredLogger("ssr", {
      minLevel: "info",
      write: (line) => lines.push(line),
    })
    logger.info("render ok", { path: "/", cookie: "secret_cookie" })
    expect(lines).toHaveLength(1)
    const parsed = JSON.parse(lines[0]) as Record<string, unknown>
    expect(parsed.service).toBe("pod-store-storefront")
    expect(parsed.cookie).toBe("[redacted]")

    const reporter = getErrorReporter({})
    expect(reporter).toBeInstanceOf(NoopErrorReporter)
    expect(reporter.enabled).toBe(false)

    expect(getErrorReporter({ ERROR_REPORTER: "log" })).toBeInstanceOf(StructuredLogErrorReporter)

    const events: string[] = []
    const custom: ErrorReporter = {
      name: "custom",
      enabled: true,
      captureException: (e) => events.push(String(e)),
      captureMessage: (m) => events.push(m),
      flush: async () => {},
    }
    setErrorReporter(custom)
    getErrorReporter().captureMessage("alert")
    expect(events).toEqual(["alert"])
  })
})
