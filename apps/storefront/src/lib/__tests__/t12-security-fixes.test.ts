import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import { describe, expect, it, vi } from "vitest"
import {
  guardMutatingRequest,
  readBoundedJsonBody,
} from "../api-guard"
import {
  BACKEND_JWT_LIFETIME_SECONDS,
  buildSessionCookieOptions,
  SESSION_COOKIE_MAX_AGE_SECONDS,
} from "../cookie-options"

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) {
      if (entry === "node_modules" || entry === ".next") continue
      walkFiles(full, out)
    } else {
      out.push(full)
    }
  }
  return out
}

describe("T12 security & correctness fixes (storefront)", () => {
  it("Item 8: every mutating storefront /api route (POST, PUT, PATCH, DELETE) calls guardMutatingRequest", () => {
    const apiDir = resolve(__dirname, "../../app/api")
    const routeFiles = walkFiles(apiDir).filter((p) => p.replace(/\\/g, "/").endsWith("/route.ts"))
    expect(routeFiles.length).toBeGreaterThan(20)

    const missingGuard: string[] = []
    for (const file of routeFiles) {
      const src = readFileSync(file, "utf8")
      const mutatingMatches = src.match(/export\s+async\s+function\s+(POST|PUT|PATCH|DELETE)\b/g)
      if (!mutatingMatches || mutatingMatches.length === 0) continue

      const guardCalls = src.match(/guardMutatingRequest\s*\(/g) ?? []
      if (guardCalls.length < mutatingMatches.length) {
        missingGuard.push(
          `${file.replace(apiDir, "/api")}: ${mutatingMatches.length} mutating handlers, ${guardCalls.length} guardMutatingRequest calls`
        )
      }
    }

    expect(missingGuard).toEqual([])
  })

  it("Item 8: guardMutatingRequest refuses cross-origin, missing Origin/Sec-Fetch-Site, and wrong Content-Type", () => {
    const badOrigin = new Request("http://localhost:58000/api/account/login", {
      method: "POST",
      headers: {
        Origin: "https://evil.example",
        "Content-Type": "application/json",
      },
      body: "{}",
    })
    expect(guardMutatingRequest(badOrigin, { expectedContentType: "json" })?.status).toBe(403)

    const noOriginNoFetchSite = new Request("http://localhost:58000/api/account/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: "{}",
    })
    expect(
      guardMutatingRequest(noOriginNoFetchSite, { expectedContentType: "json" })?.status
    ).toBe(403)

    const wrongContentType = new Request("http://localhost:58000/api/account/login", {
      method: "POST",
      headers: {
        Origin: "http://localhost:58000",
        "Content-Type": "text/plain",
      },
      body: "{}",
    })
    expect(guardMutatingRequest(wrongContentType, { expectedContentType: "json" })?.status).toBe(
      415
    )

    const validOrigin = new Request("http://localhost:58000/api/account/login", {
      method: "POST",
      headers: {
        Origin: "http://localhost:58000",
        "Content-Type": "application/json",
      },
      body: "{}",
    })
    expect(guardMutatingRequest(validOrigin, { expectedContentType: "json" })).toBeNull()

    const validSecFetchSite = new Request("http://localhost:58000/api/account/logout", {
      method: "POST",
      headers: {
        "Sec-Fetch-Site": "same-origin",
      },
    })
    expect(guardMutatingRequest(validSecFetchSite, { expectedContentType: "none" })).toBeNull()
  })

  it("Item 9: session cookie is HttpOnly, SameSite=Lax, Secure in production, Path=/, and lifetime <= backend JWT lifetime", () => {
    const prodReq = new Request("https://shop.example.com/api/account/login", {
      headers: {
        host: "shop.example.com",
        "x-forwarded-proto": "https",
      },
    })
    const opts = buildSessionCookieOptions(prodReq)
    expect(opts.httpOnly).toBe(true)
    expect(opts.sameSite).toBe("lax")
    expect(opts.secure).toBe(true)
    expect(opts.path).toBe("/")
    expect(opts.maxAge).toBeLessThanOrEqual(BACKEND_JWT_LIFETIME_SECONDS)
    expect(SESSION_COOKIE_MAX_AGE_SECONDS).toBe(86400)
  })

  it("Item 11: incomplete registration (auth identity exists without customer profile) is completed on retry register or login", async () => {
    const originalFetch = globalThis.fetch
    let profileCreated = false
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith("/auth/customer/emailpass/register")) {
        // Simulate identity already exists from interrupted first attempt
        return new Response(JSON.stringify({ message: "Identity with email already exists" }), {
          status: 401,
        })
      }
      if (url.endsWith("/auth/customer/emailpass")) {
        return new Response(
          JSON.stringify({ token: profileCreated ? "full-customer-jwt" : "orphan-auth-jwt" }),
          { status: 200 }
        )
      }
      if (url.endsWith("/store/customers/me")) {
        if (!profileCreated) {
          return new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 })
        }
        return new Response(
          JSON.stringify({
            customer: {
              id: "cus_recovered_1",
              email: "incomplete@example.com",
              first_name: "Alex",
              last_name: "Rivera",
              addresses: [],
              metadata: {},
            },
          }),
          { status: 200 }
        )
      }
      if (url.endsWith("/store/customers") && init?.method === "POST") {
        profileCreated = true
        return new Response(JSON.stringify({ customer: { id: "cus_recovered_1" } }), {
          status: 200,
        })
      }
      return new Response("not found", { status: 404 })
    })

    globalThis.fetch = mockFetch as unknown as typeof fetch
    try {
      const { POST: registerPost } = await import("../../app/api/account/register/route")
      const req = new Request("http://localhost:58000/api/account/register", {
        method: "POST",
        headers: {
          Origin: "http://localhost:58000",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: "incomplete@example.com",
          password: "ValidPassword123!",
          first_name: "Alex",
          last_name: "Rivera",
        }),
      })
      const res = await registerPost(req)
      expect(res.status).toBe(201)
      expect(profileCreated).toBe(true)
      const json = (await res.json()) as { customer: { id: string } }
      expect(json.customer.id).toBe("cus_recovered_1")
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it("Item 12: readBoundedJsonBody cuts off streaming JSON body without Content-Length at maxBytes (413)", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"data":"' + "a".repeat(600)))
        controller.enqueue(new TextEncoder().encode("b".repeat(600) + '"}'))
        controller.close()
      },
    })
    const req = new Request("http://localhost:58000/api/support/tickets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: stream,
      // @ts-expect-error Node fetch RequestInit supports duplex
      duplex: "half",
    })
    const parsed = await readBoundedJsonBody(req, 1024)
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) {
      expect(parsed.status).toBe(413)
    }
  })

  it("Item 18: review and support ticket UI files (storefront and admin) never use dangerouslySetInnerHTML or innerHTML", () => {
    const filesToAudit = [
      resolve(__dirname, "../../app/reviews/ReviewsHubClient.tsx"),
      resolve(__dirname, "../../app/review/ReviewSubmitClient.tsx"),
      resolve(__dirname, "../../app/support/SupportPageClient.tsx"),
      resolve(__dirname, "../../components/HomeReviewsSection.tsx"),
      resolve(__dirname, "../../components/product/ProductReviewsSection.tsx"),
      resolve(__dirname, "../../components/product/ProductReviewsStatic.tsx"),
      resolve(__dirname, "../../components/product/WriteReviewDialog.tsx"),
      resolve(__dirname, "../../../../backend/src/admin/routes/reviews/page.tsx"),
    ]
    for (const file of filesToAudit) {
      const src = readFileSync(file, "utf8")
      expect(src).not.toContain("dangerouslySetInnerHTML")
      expect(src).not.toContain(".innerHTML")
    }
  })
})
