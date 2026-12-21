import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { describe, expect, it } from "vitest"
import { computeMentionedTopics } from "../../modules/reviews/topics"

const REPO_ROOT = resolve(__dirname, "../../../../..")

async function loadDemoLib() {
  const url = pathToFileURL(resolve(REPO_ROOT, "tools/demo/lib.mjs")).href
  return (await import(url)) as {
    assertSafeDemoEnvironment: (env?: Record<string, string | undefined>) => void
    isLocalDatabaseUrl: (url?: string) => boolean
    buildDemoDataset: (
      products: Array<{
        id: string
        handle: string
        title: string
        product_type: string
        thumbnail: string | null
        images: string[]
        demo: boolean
      }>,
      options?: { seed?: number; now?: Date; rootDir?: string }
    ) => {
      reviews: Array<{
        id: string
        product_id: string
        product_handle: string
        author_name: string
        rating: number
        title: string
        body: string
        photos: { items: string[] }
        verified: boolean
        status: string
        is_demo: boolean
        reviewed_at: Date
      }>
      reviewPhotos: Array<{ id: string; review_id: string; is_demo: boolean; url: string }>
      helpfulVotes: Array<{ id: string; review_id: string; is_demo: boolean }>
      events: Array<{ id: string; product_id: string; event_name: string; is_demo: boolean }>
      orderCounters: Array<{ id: string; product_id: string; orders_30d: number; is_demo: boolean }>
    }
    loadBlockedTerms: (rootDir?: string) => string[]
    compileBlockedTermMatchers: (terms: string[]) => Array<{ term: string; regex: RegExp }>
    findBlockedTerm: (text: string, matchers: Array<{ term: string; regex: RegExp }>) => string | null
  }
}

function makeSampleCatalog(count = 39) {
  const types = ["mug", "ornament", "blanket", "plaque", "canvas", "hoodie", "t-shirt"]
  const handles = [
    "wreath-ornament",
    "bookmug-mug",
    "blanket-blanket",
    "garden-mug",
    "cookorn-ornament",
    "plaque-plaque",
    "anniv-canvas",
  ]
  const out = []
  for (let i = 0; i < count; i += 1) {
    const handle = handles[i] || `sample-item-${String(i).padStart(2, "0")}`
    const product_type =
      handle.endsWith("-mug")
        ? "mug"
        : handle.endsWith("-ornament")
          ? "ornament"
          : handle.endsWith("-blanket")
            ? "blanket"
            : handle.endsWith("-plaque")
              ? "plaque"
              : handle.endsWith("-canvas")
                ? "canvas"
                : types[i % types.length]
    out.push({
      id: `prod_${String(i + 1).padStart(3, "0")}`,
      handle,
      title: `Sample ${product_type} ${i + 1}`,
      product_type,
      thumbnail: `/img/${handle}.jpg`,
      images: [`/img/${handle}.jpg`, `/img/${handle}-alt.jpg`],
      demo: false,
    })
  }
  return out
}

describe("T09b demo seed safety and deterministic builder", () => {
  it("refuses to run when NODE_ENV=production or DATABASE_URL is non-local", async () => {
    const lib = await loadDemoLib()

    expect(() =>
      lib.assertSafeDemoEnvironment({
        NODE_ENV: "production",
        DATABASE_URL: "postgres://pod:pod@localhost:55433/podstore",
      })
    ).toThrow(/NODE_ENV=production/i)

    expect(() =>
      lib.assertSafeDemoEnvironment({
        NODE_ENV: "development",
        DATABASE_URL: "postgres://pod:pod@db.prod.example.com:5432/podstore",
      })
    ).toThrow(/non-local database host/i)

    expect(() =>
      lib.assertSafeDemoEnvironment({
        NODE_ENV: "development",
        DATABASE_URL: "postgres://pod:pod@10.0.0.15:5432/podstore",
      })
    ).toThrow(/non-local database host/i)

    expect(() =>
      lib.assertSafeDemoEnvironment({
        NODE_ENV: "development",
        DATABASE_URL: "",
      })
    ).toThrow(/DATABASE_URL/i)

    expect(() =>
      lib.assertSafeDemoEnvironment({
        NODE_ENV: "development",
        DATABASE_URL: "postgres://pod:pod@localhost:55433/podstore",
      })
    ).not.toThrow()

    expect(lib.isLocalDatabaseUrl("postgres://pod:pod@127.0.0.1:55433/podstore")).toBe(true)
    expect(lib.isLocalDatabaseUrl("postgres://pod:pod@[::1]:55433/podstore")).toBe(true)
    expect(lib.isLocalDatabaseUrl("postgres://pod:pod@rds.amazonaws.com:5432/podstore")).toBe(false)
  })

  it("builds a deterministic 300-400 review dataset matching topics and blocked-terms rules", async () => {
    const lib = await loadDemoLib()
    const products = makeSampleCatalog(39)
    const fixedNow = new Date("2026-12-03T12:00:00Z")

    const run1 = lib.buildDemoDataset(products, { now: fixedNow, rootDir: REPO_ROOT })
    const run2 = lib.buildDemoDataset(products, { now: fixedNow, rootDir: REPO_ROOT })

    expect(run1.reviews.length).toBeGreaterThanOrEqual(300)
    expect(run1.reviews.length).toBeLessThanOrEqual(400)
    expect(run2.reviews.length).toBe(run1.reviews.length)
    expect(run2.reviewPhotos.length).toBe(run1.reviewPhotos.length)
    expect(run2.helpfulVotes.length).toBe(run1.helpfulVotes.length)
    expect(run2.events.length).toBe(run1.events.length)
    expect(run2.orderCounters.length).toBe(run1.orderCounters.length)
    expect(run2.reviews[0]).toEqual(run1.reviews[0])

    // Every generated row is marked is_demo: true
    expect(run1.reviews.every((r) => r.is_demo && r.verified && r.status === "approved")).toBe(true)
    expect(run1.reviewPhotos.every((p) => p.is_demo)).toBe(true)
    expect(run1.helpfulVotes.every((v) => v.is_demo)).toBe(true)
    expect(run1.events.every((e) => e.is_demo)).toBe(true)
    expect(run1.orderCounters.every((c) => c.is_demo)).toBe(true)

    // Distribution checks: uneven spread, ~1/5 empty, some heroes 40-90
    const countsByHandle = new Map<string, number>()
    for (const r of run1.reviews) {
      countsByHandle.set(r.product_handle, (countsByHandle.get(r.product_handle) ?? 0) + 1)
    }
    const emptyCount = products.filter((p) => !countsByHandle.has(p.handle)).length
    expect(emptyCount).toBeGreaterThanOrEqual(6)
    expect(emptyCount).toBeLessThanOrEqual(10)

    const heroCounts = [...countsByHandle.values()].filter((c) => c >= 40 && c <= 90)
    expect(heroCounts.length).toBeGreaterThanOrEqual(2)

    // Photos roughly 10-22%
    const photoRatio = run1.reviewPhotos.length / run1.reviews.length
    expect(photoRatio).toBeGreaterThan(0.08)
    expect(photoRatio).toBeLessThan(0.25)

    // Helpful votes, storefront events, and order counters populated
    expect(run1.helpfulVotes.length).toBeGreaterThan(100)
    expect(run1.events.length).toBeGreaterThan(30)
    expect(run1.orderCounters.length).toBeGreaterThanOrEqual(3)

    // Topics match review-topics.json so "mentioned in reviews" has counts
    const topics = computeMentionedTopics(run1.reviews)
    expect(topics.length).toBeGreaterThanOrEqual(5)

    // Blocked terms clean
    const matchers = lib.compileBlockedTermMatchers(lib.loadBlockedTerms(REPO_ROOT))
    for (const r of run1.reviews) {
      expect(lib.findBlockedTerm(r.author_name, matchers)).toBeNull()
      expect(lib.findBlockedTerm(r.title, matchers)).toBeNull()
      expect(lib.findBlockedTerm(r.body, matchers)).toBeNull()
    }
  })
})
