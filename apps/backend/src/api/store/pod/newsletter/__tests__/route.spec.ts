import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { describe, expect, it } from "vitest"
import { POD_MODULE } from "../../../../../modules/pod"
import { normalizeNewsletterEmail, normalizeNewsletterSource, POST } from "../route"

function mockResponse() {
  const state: { statusCode: number; body: unknown } = { statusCode: 0, body: null }
  const res = {
    status(code: number) {
      state.statusCode = code
      return res
    },
    json(payload: unknown) {
      state.body = payload
      return res
    },
  } as unknown as MedusaResponse
  return { res, state }
}

function createInMemoryPodScope() {
  const rows: Array<{ id: string; email: string; consented_at: Date; source: string }> = []
  const podService = {
    async listNewsletterSubscribers(filter: { email?: string }) {
      if (!filter.email) return rows
      return rows.filter((r) => r.email === filter.email)
    },
    async createNewsletterSubscribers(data: {
      email: string
      consented_at: Date
      source: string
    }) {
      if (rows.some((r) => r.email === data.email)) {
        const err = new Error("duplicate key value violates unique constraint") as Error & {
          code: string
        }
        err.code = "23505"
        throw err
      }
      const created = { id: `podsub_${rows.length + 1}`, ...data }
      rows.push(created)
      return created
    },
  }
  const scope = {
    resolve(key: string) {
      if (key === POD_MODULE) return podService
      throw new Error(`Unexpected resolve ${key}`)
    },
  }
  return { scope, rows }
}

describe("POST /store/pod/newsletter (T03-5)", () => {
  it("normalizes valid emails and sources and rejects invalid emails", () => {
    expect(normalizeNewsletterEmail("  Shopper@Example.COM ")).toBe("shopper@example.com")
    expect(normalizeNewsletterEmail("")).toBeNull()
    expect(normalizeNewsletterEmail("not-an-email")).toBeNull()
    expect(normalizeNewsletterEmail("a@b")).toBeNull()
    expect(normalizeNewsletterSource("storefront-footer")).toBe("storefront-footer")
    expect(normalizeNewsletterSource("bad source!!")).toBe("storefront-footer")
  })

  it("returns 400 on invalid email", async () => {
    const { scope } = createInMemoryPodScope()
    const { res, state } = mockResponse()
    await POST({ body: { email: "bad-email" }, scope } as unknown as MedusaRequest, res)
    expect(state.statusCode).toBe(400)
    expect(state.body).toMatchObject({ ok: false })
  })

  it("stores subscriber in pod module DB and returns identical 200 response on duplicate without revealing existence", async () => {
    const { scope, rows } = createInMemoryPodScope()

    const first = mockResponse()
    await POST(
      {
        body: { email: "GiftBuyer@Example.com", source: "storefront-footer" },
        scope,
      } as unknown as MedusaRequest,
      first.res
    )
    expect(first.state.statusCode).toBe(200)
    expect(rows).toHaveLength(1)
    expect(rows[0].email).toBe("giftbuyer@example.com")
    expect(rows[0].source).toBe("storefront-footer")
    expect(rows[0].consented_at).toBeInstanceOf(Date)

    const second = mockResponse()
    await POST(
      {
        body: { email: "giftbuyer@example.com", source: "storefront-footer" },
        scope,
      } as unknown as MedusaRequest,
      second.res
    )
    expect(second.state.statusCode).toBe(200)
    // Exact same status and payload — never reveals that email already existed
    expect(second.state.body).toEqual(first.state.body)
    expect((second.state.body as Record<string, unknown>).already_subscribed).toBeUndefined()
    // No duplicate row created
    expect(rows).toHaveLength(1)
  })
})
