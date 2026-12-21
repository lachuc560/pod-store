import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { POST as uploadsPost } from "@/app/api/uploads/route"
import {
  assertStorefrontOriginConfig,
  BFF_AUTH_HEADER,
  forwardShopperIpHeaders,
  getAllowedSiteOrigins,
  guardMutatingRequest,
  readBoundedJsonBody,
  readBoundedRequestBytes,
  resolveStorefrontShopperIp,
} from "@/lib/api-guard"
import { ACCOUNT_WISHLIST_SCHEMA } from "@/lib/api-schemas"

function walkRouteFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkRouteFiles(full))
    else if (entry.name === "route.ts") out.push(full)
  }
  return out.sort()
}

describe("T14 re-review fixes (storefront: Items 7, 8, 10)", () => {
  it("Item 7 (N05, 18): resolves shopper IP strictly via TRUSTED_PROXY_CIDRS and signs X-BFF-Auth HMAC", () => {
    const secret = "t14_bff_secret_0123456789abcdef0123456789abcdef"

    // Direct untrusted peer spoofing X-Forwarded-For -> ignores header and uses socket peer
    const untrustedReq = Object.assign(
      new Request("http://localhost:58000/api/newsletter", {
        method: "POST",
        headers: { "x-forwarded-for": "127.0.0.1, 10.0.0.1" },
      }),
      { socket: { remoteAddress: "198.51.100.42" } }
    )
    expect(resolveStorefrontShopperIp(untrustedReq)).toBe("198.51.100.42")

    // Trusted Caddy peer (172.18.0.5) forwarding shopper IP -> takes Caddy's IP and signs X-BFF-Auth
    const caddyReq = Object.assign(
      new Request("http://localhost:58000/api/newsletter", {
        method: "POST",
        headers: { "x-forwarded-for": "203.0.113.88" },
      }),
      { socket: { remoteAddress: "172.18.0.5" } }
    )
    const nowMs = Date.UTC(2026, 11, 4, 12, 0, 0)
    const forwarded = forwardShopperIpHeaders(
      caddyReq,
      { BFF_AUTH_SECRET: secret },
      nowMs
    )
    expect(forwarded["x-forwarded-for"]).toBe("203.0.113.88")
    expect(forwarded[BFF_AUTH_HEADER]).toMatch(/^v1\.\d+\.[0-9a-f]{64}$/)

    // Caddyfile overwrites X-Forwarded-For with {remote_host} and strips external X-BFF-Auth
    const caddyPath = resolve(process.cwd(), "../../infra/Caddyfile")
    expect(existsSync(caddyPath)).toBe(true)
    const caddyfile = readFileSync(caddyPath, "utf8")
    expect(caddyfile).toContain("header_up X-Forwarded-For {remote_host}")
    expect(caddyfile).toContain("header_up -X-BFF-Auth")
  })

  it("Item 8 (N15, 16): production allowed origins come strictly from STORE_URL/ADMIN_URL (never Host or X-Forwarded-Host) and startup refuses missing/non-https STORE_URL", () => {
    const reqWithSpoofedHosts = new Request("http://internal-storefront:58000/api/newsletter", {
      method: "POST",
      headers: {
        host: "evil-host.example.com",
        "x-forwarded-host": "attacker.example.com",
        "x-forwarded-proto": "https",
        origin: "https://attacker.example.com",
      },
    })

    const prodAllowed = getAllowedSiteOrigins(reqWithSpoofedHosts, {
      NODE_ENV: "production",
      STORE_URL: "https://shop.example.com",
      ADMIN_URL: "https://admin.example.com",
    })
    expect([...prodAllowed]).toEqual(["https://shop.example.com"])
    expect(prodAllowed.has("https://attacker.example.com")).toBe(false)
    expect(prodAllowed.has("https://evil-host.example.com")).toBe(false)

    const prodAdminAllowed = getAllowedSiteOrigins(
      reqWithSpoofedHosts,
      {
        NODE_ENV: "production",
        STORE_URL: "https://shop.example.com",
        ADMIN_URL: "https://admin.example.com",
      },
      { allowAdminOrigin: true }
    )
    expect(prodAdminAllowed.has("https://shop.example.com")).toBe(true)
    expect(prodAdminAllowed.has("https://admin.example.com")).toBe(true)
    expect(prodAdminAllowed.has("https://attacker.example.com")).toBe(false)

    // Startup refuses missing STORE_URL in production
    expect(() =>
      assertStorefrontOriginConfig({ NODE_ENV: "production" })
    ).toThrow(/STORE_URL/)

    // Startup refuses non-https STORE_URL on non-localhost domain
    expect(() =>
      assertStorefrontOriginConfig({
        NODE_ENV: "production",
        STORE_URL: "http://shop.example.com",
      })
    ).toThrow(/https:\/\//)

    // Startup allows http://localhost in production (local prod smoke / dev prod build)
    expect(() =>
      assertStorefrontOriginConfig({
        NODE_ENV: "production",
        STORE_URL: "http://localhost:58000",
      })
    ).not.toThrow()

    // Startup allows https://shop.example.com in production
    expect(() =>
      assertStorefrontOriginConfig({
        NODE_ENV: "production",
        STORE_URL: "https://shop.example.com",
      })
    ).not.toThrow()

    // Development allows localhost origins, never X-Forwarded-Host
    const devAllowed = getAllowedSiteOrigins(reqWithSpoofedHosts, {
      NODE_ENV: "development",
    })
    expect(devAllowed.has("http://localhost:58000")).toBe(true)
    expect(devAllowed.has("https://attacker.example.com")).toBe(false)

    // guardMutatingRequest refuses spoofed X-Forwarded-Host origin in production
    const prevNodeEnv = process.env.NODE_ENV
    const prevStoreUrl = process.env.STORE_URL
    try {
      ;(process.env as Record<string, string | undefined>).NODE_ENV = "production"
      process.env.STORE_URL = "https://shop.example.com"
      const blocked = guardMutatingRequest(reqWithSpoofedHosts, { expectedContentType: "json" })
      expect(blocked?.status).toBe(403)
    } finally {
      ;(process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv
      process.env.STORE_URL = prevStoreUrl
    }
  })

  it("Item 10 (21): storefront multipart upload enforces size cap WHILE streaming without Content-Length", async () => {
    // 1. Unit check on readBoundedRequestBytes with chunked stream (no Content-Length)
    let chunksPulled = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksPulled += 1
        if (chunksPulled <= 10) {
          controller.enqueue(new Uint8Array(512)) // 5 KB total if uncancelled
        } else {
          controller.close()
        }
      },
    })
    const smallReq = new Request("http://localhost:58000/api/uploads", {
      method: "POST",
      headers: {
        origin: "http://localhost:58000",
        "content-type": "multipart/form-data; boundary=---t14",
      },
      body: stream,
      duplex: "half",
    } as RequestInit)

    const res = await readBoundedRequestBytes(smallReq, 1024, "Too large")
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.status).toBe(413)
    // Stream aborted early once cumulative bytes exceeded 1024 (3 chunks * 512 = 1536)
    expect(chunksPulled).toBeLessThanOrEqual(4)

    // 2. End-to-end route check on POST /api/uploads with > 21 MB streamed body and NO Content-Length
    let uploadChunks = 0
    const oversizedMultipartStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        uploadChunks += 1
        if (uploadChunks <= 30) {
          controller.enqueue(new Uint8Array(1024 * 1024)) // 1 MB chunks -> exceeds 21 MB at chunk 22
        } else {
          controller.close()
        }
      },
    })
    const uploadReq = new Request("http://localhost:58000/api/uploads", {
      method: "POST",
      headers: {
        origin: "http://localhost:58000",
        "content-type": "multipart/form-data; boundary=---t14",
        "x-forwarded-for": "198.51.100.77",
      },
      body: oversizedMultipartStream,
      duplex: "half",
    } as RequestInit)

    const origFetch = globalThis.fetch
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const stream = init?.body as ReadableStream<Uint8Array> | null
      if (stream && typeof stream.getReader === "function") {
        const reader = stream.getReader()
        while (true) {
          const { done } = await reader.read()
          if (done) break
        }
      }
      return new Response(JSON.stringify({ id: "podupl_should_not_finish" }), { status: 201 })
    }) as typeof fetch

    try {
      const routeRes = await uploadsPost(uploadReq)
      expect(routeRes.status).toBe(413)
      expect(uploadChunks).toBeLessThan(30)
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it("Item 10 (N14): readBoundedJsonBody refuses non-plain-object JSON values and validates fields with schema on every route", async () => {
    for (const rawJson of ["null", "[]", '"hello"', "42", "true"]) {
      const req = new Request("http://localhost:58000/api/account/wishlist", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: rawJson,
      })
      const parsed = await readBoundedJsonBody(req, { schema: ACCOUNT_WISHLIST_SCHEMA })
      expect(parsed.ok).toBe(false)
      if (!parsed.ok) {
        expect(parsed.status).toBe(400)
        expect(parsed.error).toContain("JSON object")
      }
    }

    // Valid object with wrong field type -> rejected by schema with 400
    const badFieldReq = new Request("http://localhost:58000/api/account/wishlist", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: "not-an-array" }),
    })
    const badFieldRes = await readBoundedJsonBody(badFieldReq, {
      schema: ACCOUNT_WISHLIST_SCHEMA,
    })
    expect(badFieldRes.ok).toBe(false)
    if (!badFieldRes.ok) expect(badFieldRes.status).toBe(400)

    // Route walker: EVERY storefront /api route calling readBoundedJsonBody MUST pass a schema
    const apiRoot = resolve(process.cwd(), "src/app/api")
    const routeFiles = walkRouteFiles(apiRoot)
    const missingSchema: string[] = []
    let checked = 0
    for (const file of routeFiles) {
      const src = readFileSync(file, "utf8")
      if (!src.includes("readBoundedJsonBody")) continue
      checked += 1
      if (!/readBoundedJsonBody[\s\S]*?schema\s*:/.test(src)) {
        missingSchema.push(file)
      }
    }
    expect(checked).toBeGreaterThanOrEqual(20)
    expect(missingSchema).toEqual([])
  })
})
