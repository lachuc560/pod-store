import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const cookieJar = new Map<string, string>()
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
  }),
  headers: async () => new Headers(),
}))

import { POST as recover } from "../../app/api/cart/recover/route"
import { POST as preferences } from "../../app/api/newsletter/preferences/route"
import { GET as oneClickGet, POST as oneClick } from "../../app/unsubscribe/one-click/route"

const ORIGIN = "http://localhost:58000"
const TOKEN = `v1.podsub_abcdef.1900000000.${"a".repeat(64)}`
const OLD_CART = "cart_01AAAAAAAAAAAAAAAAAAAAAAAA"
const NEW_CART = "cart_01BBBBBBBBBBBBBBBBBBBBBBBB"
const SECRET = "c".repeat(64)

let calls: Array<{ url: string; body: Record<string, unknown> | null }> = []
let replies: Record<string, (body: Record<string, unknown> | null) => [number, unknown]> = {}

beforeEach(() => {
  calls = []
  cookieJar.clear()
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null
    calls.push({ url: String(url), body })
    const key = Object.keys(replies).find((k) => String(url).includes(k))
    const [status, json] = key ? replies[key](body) : [500, {}]
    return new Response(JSON.stringify(json), { status })
  })
})
afterEach(() => vi.unstubAllGlobals())

const json = (path: string, body: unknown, origin: string | null = ORIGIN) =>
  new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(origin ? { origin } : {}) },
    body: JSON.stringify(body),
  })

describe("unsubscribe", () => {
  it("one-click POST unsubscribes without an Origin header, for both RFC 8058 body types", async () => {
    replies = { "email-preferences": () => [200, { ok: true }] }
    const form = new FormData()
    form.set("List-Unsubscribe", "One-Click")
    for (const body of [new URLSearchParams({ "List-Unsubscribe": "One-Click" }), form]) {
      const res = await oneClick(
        new Request(`${ORIGIN}/unsubscribe/one-click?token=${TOKEN}`, { method: "POST", body })
      )
      expect(res.status).toBe(200)
    }
    expect(calls.map((c) => c.body)).toEqual([
      { token: TOKEN, action: "unsubscribe", source: "one-click" },
      { token: TOKEN, action: "unsubscribe", source: "one-click" },
    ])
  })

  it("one-click refuses a missing confirmation, and GET only redirects to the page", async () => {
    const res = await oneClick(
      new Request(`${ORIGIN}/unsubscribe/one-click?token=${TOKEN}`, {
        method: "POST",
        body: new URLSearchParams({ a: "b" }),
      })
    )
    expect(res.status).toBe(400)
    const get = oneClickGet(new Request(`${ORIGIN}/unsubscribe/one-click?token=${TOKEN}`))
    expect(get.status).toBe(303)
    expect(get.headers.get("location")).toBe(`/unsubscribe?token=${TOKEN}`)
    expect(calls).toHaveLength(0)
  })

  it("the page endpoint needs the same origin, a known action, and passes on bad links", async () => {
    replies = { "email-preferences": () => [410, { ok: false, reason: "expired" }] }
    const path = "/api/newsletter/preferences"
    expect((await preferences(json(path, { token: TOKEN, action: "unsubscribe" }, null))).status).toBe(403)
    expect((await preferences(json(path, { token: TOKEN, action: "check" }))).status).toBe(400)
    expect(calls).toHaveLength(0)
    const res = await preferences(json(path, { token: TOKEN, action: "unsubscribe" }))
    expect(res.status).toBe(410)
    expect(await res.json()).toEqual({ result: "expired" })
  })
})

describe("cart recovery", () => {
  const path = "/api/cart/recover"
  const restored = { status: "restored", cart_id: NEW_CART, checkout_secret: SECRET, skipped: [] }

  it("puts the new cart and secret in the httpOnly cookie and not in the response", async () => {
    replies = { "cart-recovery": () => [200, restored] }
    const res = await recover(json(path, { token: TOKEN }))
    expect(res.status).toBe(200)
    const body = await res.text()
    expect(body).not.toContain(NEW_CART)
    expect(body).not.toContain(SECRET)
    const cookie = res.headers.get("set-cookie") || ""
    expect(cookie).toContain(`pod_cart_id=${NEW_CART}.${SECRET}`)
    expect(cookie.toLowerCase()).toContain("httponly")
  })

  it("asks before replacing a cart with items, and replaces only when told to", async () => {
    cookieJar.set("pod_cart_id", `${OLD_CART}.${SECRET}`)
    replies = {
      "cart-recovery": (b) => [200, b?.mode === "check" ? { status: "ready" } : restored],
      "/store/pod/carts/": () => [200, { cart: { id: OLD_CART }, totals: { count: 2 } }],
    }
    const ask = await recover(json(path, { token: TOKEN }))
    expect(await ask.json()).toEqual({ status: "confirm", current_count: 2 })
    expect(ask.headers.get("set-cookie")).toBeNull()
    expect(calls.some((c) => c.body?.mode === "restore")).toBe(false)
    const go = await recover(json(path, { token: TOKEN, replace: true }))
    expect(go.headers.get("set-cookie")).toContain(NEW_CART)
  })

  it("leaves the cookie alone for the current cart, a used cart and a backend failure", async () => {
    cookieJar.set("pod_cart_id", `${OLD_CART}.${SECRET}`)
    for (const [reply, status] of [
      [[200, { status: "current" }], 200],
      [[410, { status: "unavailable" }], 410],
      [[500, {}], 503],
    ] as Array<[[number, unknown], number]>) {
      replies = { "cart-recovery": () => reply }
      const res = await recover(json(path, { token: TOKEN }))
      expect(res.status).toBe(status)
      expect(res.headers.get("set-cookie")).toBeNull()
    }
  })
})
