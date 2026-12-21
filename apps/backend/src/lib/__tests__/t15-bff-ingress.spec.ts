import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it, vi } from "vitest"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { enforceBffAuthForStorePod } from "../../api/middlewares"
import { BFF_AUTH_HEADER, hasValidBffAuth, signBffAuthHeader } from "../client-ip"

function makeRes() {
  const state: { statusCode: number | null; body: unknown } = { statusCode: null, body: null }
  const res = {
    status(code: number) {
      state.statusCode = code
      return this
    },
    json(payload: unknown) {
      state.body = payload
      return this
    },
  } as unknown as MedusaResponse
  return { res, state }
}

describe("N16: BFF-only /store/pod/* ingress enforcement", () => {
  const secret = "prod_bff_t15_secret_0123456789abcdef0123456789abcdef"

  it("refuses /store/pod/* in production without valid X-BFF-Auth (403) and allows valid signed BFF requests", () => {
    const prevNodeEnv = process.env.NODE_ENV
    const prevSecret = process.env.BFF_AUTH_SECRET
    process.env.NODE_ENV = "production"
    process.env.BFF_AUTH_SECRET = secret

    try {
      // 1. Missing X-BFF-Auth -> 403
      {
        const next = vi.fn()
        const { res, state } = makeRes()
        const req = {
          headers: { "x-forwarded-for": "198.51.100.42" },
          socket: { remoteAddress: "172.18.0.5" },
        } as unknown as MedusaRequest
        enforceBffAuthForStorePod(req, res, next)
        expect(next).not.toHaveBeenCalled()
        expect(state.statusCode).toBe(403)
      }

      // 2. Tampered X-BFF-Auth -> 403
      {
        const next = vi.fn()
        const { res, state } = makeRes()
        const sig = signBffAuthHeader("198.51.100.99", secret)!
        const req = {
          headers: {
            "x-forwarded-for": "198.51.100.42",
            [BFF_AUTH_HEADER]: sig,
          },
          socket: { remoteAddress: "172.18.0.5" },
        } as unknown as MedusaRequest
        enforceBffAuthForStorePod(req, res, next)
        expect(next).not.toHaveBeenCalled()
        expect(state.statusCode).toBe(403)
      }

      // 3. Untrusted direct socket peer even with valid signature -> 403
      {
        const next = vi.fn()
        const { res, state } = makeRes()
        const sig = signBffAuthHeader("198.51.100.42", secret)!
        const req = {
          headers: {
            "x-forwarded-for": "198.51.100.42",
            [BFF_AUTH_HEADER]: sig,
          },
          socket: { remoteAddress: "203.0.113.5" },
        } as unknown as MedusaRequest
        enforceBffAuthForStorePod(req, res, next)
        expect(next).not.toHaveBeenCalled()
        expect(state.statusCode).toBe(403)
      }

      // 4. Valid signature from trusted storefront BFF peer -> allowed
      {
        const next = vi.fn()
        const { res, state } = makeRes()
        const sig = signBffAuthHeader("198.51.100.42", secret)!
        const req = {
          headers: {
            "x-forwarded-for": "198.51.100.42",
            [BFF_AUTH_HEADER]: sig,
          },
          socket: { remoteAddress: "172.18.0.5" },
        } as unknown as MedusaRequest
        expect(hasValidBffAuth(req, { BFF_AUTH_SECRET: secret })).toBe(true)
        enforceBffAuthForStorePod(req, res, next)
        expect(next).toHaveBeenCalledTimes(1)
        expect(state.statusCode).toBeNull()
      }
    } finally {
      process.env.NODE_ENV = prevNodeEnv
      if (prevSecret === undefined) delete process.env.BFF_AUTH_SECRET
      else process.env.BFF_AUTH_SECRET = prevSecret
    }
  })

  it("infra/Caddyfile refuses /store/* on the public host while keeping explicit webhook paths and admin host", () => {
    const caddyfilePath = resolve(__dirname, "../../../../../infra/Caddyfile")
    const caddyfile = readFileSync(caddyfilePath, "utf8")

    // Must not proxy /store/* or /store/pod/uploads* to backend on public host
    expect(caddyfile).not.toMatch(/path\s+[^\n]*\/store\/pod\/uploads/)
    expect(caddyfile).not.toMatch(/@backend_public[\s\S]*?\/store\/\*/)

    // Explicit /store block responds 403
    expect(caddyfile).toMatch(/@blocked_store\s*\{\s*path\s+\/store\s+\/store\/\*\s*\}/)
    expect(caddyfile).toMatch(/handle\s+@blocked_store\s*\{\s*respond\s+"Forbidden"\s+403\s*\}/)

    // Explicit webhook paths preserved
    expect(caddyfile).toContain("/webhooks/stripe")
    expect(caddyfile).toContain("/webhooks/paypal")

    // Admin remains on dedicated admin host
    expect(caddyfile).toContain("{$ADMIN_DOMAIN:admin.localhost}")
  })
})
