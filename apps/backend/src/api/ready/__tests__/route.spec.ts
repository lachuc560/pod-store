import { describe, expect, it } from "vitest"
import { buildPublicReadyBody } from "../route"

describe("/ready public body (item 7)", () => {
  it("returns booleans only, never error text or latency", () => {
    const body = buildPublicReadyBody({
      postgres: { ok: false, latency_ms: 12, error: 'password authentication failed for user "podstore" at 10.0.0.5' },
      redis: { ok: true, latency_ms: 2 },
      meilisearch: { ok: false, latency_ms: 2500, error: "connect ECONNREFUSED 127.0.0.1:57700" },
    })
    expect(body).toEqual({
      ok: false,
      status: "not_ready",
      checks: { db: false, redis: true, search: false },
    })
    const text = JSON.stringify(body)
    expect(text).not.toContain("password")
    expect(text).not.toContain("ECONNREFUSED")
    expect(text).not.toContain("latency")
  })

  it("reports ready with ok:true when every dependency answers", () => {
    const body = buildPublicReadyBody({
      postgres: { ok: true, latency_ms: 1 },
      redis: { ok: true, latency_ms: 1 },
      meilisearch: { ok: true, latency_ms: 1 },
    })
    expect(body).toEqual({ ok: true, status: "ready", checks: { db: true, redis: true, search: true } })
  })
})
