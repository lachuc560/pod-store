import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
// @ts-expect-error ESM script without .d.ts
import * as reviewImporter from "../../../../../../tools/reviews/import.mjs"

const FIXTURES_DIR = resolve(__dirname, "../../../../../../tools/reviews/test/fixtures")
const FIXED_NOW = new Date("2026-12-03T12:00:00Z")

describe("review CSV importer (tools/reviews/import.mjs)", () => {
  it("validates fixture rows (including two reviews on one order_ref) and performs dry-run by default without calling backend", async () => {
    let fetched = false
    const res = await reviewImporter.importReviewsFromDir({
      dir: FIXTURES_DIR,
      live: false,
      now: FIXED_NOW,
      fetchImpl: async () => {
        fetched = true
        throw new Error("Unexpected fetch during dry run")
      },
    })

    expect(res.ok).toBe(true)
    expect(res.mode).toBe("dry-run")
    expect(res.validRows).toBe(4)
    expect(res.created).toBe(0)
    expect(res.targetStatus).toBe("pending")
    expect(fetched).toBe(false)
  })

  it("enforces required source, required external_id, and rejects remote photo URLs", () => {
    const missingSource = reviewImporter.validateReviewRow(
      {
        design_uid: "garden",
        template: "mug",
        rating: "5",
        title: "Great mug",
        body: "Loved the watercolour flowers and name layout.",
        author_name: "Sarah",
        date: "2026-11-18",
        source: "",
        external_id: "ext-1",
        source_url: "https://example.test/r/1",
        order_ref: "",
        photo: "",
      },
      2,
      "test.csv",
      { now: FIXED_NOW }
    )
    expect(missingSource.ok).toBe(false)
    expect(missingSource.errors.some((e: string) => e.includes("source is required"))).toBe(true)

    const missingExternalId = reviewImporter.validateReviewRow(
      {
        design_uid: "garden",
        template: "mug",
        rating: "5",
        title: "Great mug",
        body: "Loved the watercolour flowers and name layout.",
        author_name: "Sarah",
        date: "2026-11-18",
        source: "Etsy",
        external_id: "",
        source_url: "",
        order_ref: "ETSY-1001",
        photo: "",
      },
      3,
      "test.csv",
      { now: FIXED_NOW }
    )
    expect(missingExternalId.ok).toBe(false)
    expect(
      missingExternalId.errors.some((e: string) => e.includes("external_id is required"))
    ).toBe(true)

    const remotePhoto = reviewImporter.validateReviewRow(
      {
        design_uid: "garden",
        template: "mug",
        rating: "5",
        title: "Great mug",
        body: "Loved the watercolour flowers and name layout.",
        author_name: "Sarah",
        date: "2026-11-18",
        source: "Etsy",
        external_id: "ext-remote-1",
        source_url: "",
        order_ref: "ETSY-1001",
        photo: "https://remote.example/tracker.jpg",
      },
      4,
      "test.csv",
      { now: FIXED_NOW }
    )
    expect(remotePhoto.ok).toBe(false)
    expect(
      remotePhoto.errors.some((e: string) => e.includes("remote photo URLs are rejected"))
    ).toBe(true)
  })

  it("imports two reviews from one order and is idempotent by (source, external_id) across repeated live runs", async () => {
    const store = new Set<string>()
    const fakeFetch = async (url: string, init?: RequestInit) => {
      if (url.endsWith("/auth/user/emailpass")) {
        return new Response(JSON.stringify({ token: "jwt" }), { status: 200 })
      }
      const payload = JSON.parse(String(init?.body || "{}"))
      const key = reviewImporter.buildIdempotencyKey(payload.source, payload.external_id)
      if (store.has(key)) {
        return new Response(JSON.stringify({ ok: true, duplicate: true }), { status: 200 })
      }
      store.add(key)
      return new Response(JSON.stringify({ ok: true, duplicate: false }), { status: 201 })
    }

    const run1 = await reviewImporter.importReviewsFromDir({
      dir: FIXTURES_DIR,
      live: true,
      approve: false,
      now: FIXED_NOW,
      adminEmail: "admin@example.test",
      adminPassword: "pw",
      fetchImpl: fakeFetch,
    })
    expect(run1.ok).toBe(true)
    expect(run1.created).toBe(4)
    expect(run1.duplicates).toBe(0)

    const run2 = await reviewImporter.importReviewsFromDir({
      dir: FIXTURES_DIR,
      live: true,
      approve: false,
      now: FIXED_NOW,
      adminEmail: "admin@example.test",
      adminPassword: "pw",
      fetchImpl: fakeFetch,
    })
    expect(run2.ok).toBe(true)
    expect(run2.created).toBe(0)
    expect(run2.duplicates).toBe(4)
  })
})
