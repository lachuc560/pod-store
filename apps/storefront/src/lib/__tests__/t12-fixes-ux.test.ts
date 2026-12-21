import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { truncateEmailMiddle } from "../../app/account/AccountClient"
import { shouldHideFooterNewsletter } from "../../components/SiteFooterInteractive"
import { hasLoadableGuideCover, loadAllGiftGuides } from "../guides"
import { dedupeProductsByDesign } from "../home-visibility"
import type { SearchProductHit } from "../search"

function makeHit(overrides: Partial<SearchProductHit>): SearchProductHit {
  return {
    id: "prod_1",
    handle: "sample-mug",
    title: "Sample Mug",
    product_type: "mug",
    price_min: 19.95,
    compare_at_price: null,
    thumbnail: "/img/garden-sales.jpg",
    ...overrides,
  }
}

describe("T12 UX fix helpers", () => {
  it("dedupeProductsByDesign keeps one card per design and picks bestseller", () => {
    const hits = [
      makeHit({
        id: "p_sweat",
        handle: "pine-ridge-classic-sweatshirt",
        title: "Pine Ridge Trail Club Classic",
        product_type: "sweatshirt",
        orders_30d: 1,
      }),
      makeHit({
        id: "p_hoodie",
        handle: "pine-ridge-classic-hoodie",
        title: "Pine Ridge Trail Club Classic",
        product_type: "hoodie",
        orders_30d: 9,
      }),
      makeHit({
        id: "p_mug",
        handle: "golfmug-mug",
        title: "Best Dad by Par Golf Mug",
        product_type: "mug",
        orders_30d: 2,
      }),
    ]
    const out = dedupeProductsByDesign(hits, 6)
    expect(out.map((h) => h.id)).toEqual(["p_hoodie", "p_mug"])
  })

  it("loadAllGiftGuides skips guide cards whose cover image is missing on disk", () => {
    const dir = mkdtempSync(join(tmpdir(), "pod-guides-"))
    const imgDir = mkdtempSync(join(tmpdir(), "pod-imgs-"))
    writeFileSync(join(imgDir, "valid.jpg"), Buffer.from("fake-jpg-bytes"))
    writeFileSync(
      join(dir, "good-guide.md"),
      "---\ntitle: Good Guide\ncover: /img/valid.jpg\ndate: 2026-12-01\n---\n\n# Good Guide\n\nBody.\n"
    )
    writeFileSync(
      join(dir, "missing-cover.md"),
      "---\ntitle: Broken Guide\ncover: /img/does-not-exist.jpg\ndate: 2026-12-02\n---\n\n# Broken Guide\n\nBody.\n"
    )
    expect(hasLoadableGuideCover("/img/valid.jpg", imgDir)).toBe(true)
    expect(hasLoadableGuideCover("/img/does-not-exist.jpg", imgDir)).toBe(false)
    expect(hasLoadableGuideCover("", imgDir)).toBe(false)

    const loaded = loadAllGiftGuides(dir, { imgDir })
    expect(loaded).toHaveLength(1)
    expect(loaded[0].slug).toBe("good-guide")
  })

  it("shouldHideFooterNewsletter hides newsletter on transactional routes only", () => {
    for (const path of [
      "/support",
      "/account",
      "/account/orders",
      "/checkout",
      "/cart",
      "/track-order",
    ]) {
      expect(shouldHideFooterNewsletter(path)).toBe(true)
    }
    for (const path of ["/", "/shop/mug", "/reviews", "/guides"]) {
      expect(shouldHideFooterNewsletter(path)).toBe(false)
    }
  })

  it("truncateEmailMiddle shortens long emails in the middle and keeps short ones intact", () => {
    expect(truncateEmailMiddle("alex@example.com")).toBe("alex@example.com")
    const longEmail = "t12-390-1796234957145@example.com"
    const short = truncateEmailMiddle(longEmail, 26)
    expect(short.length).toBeLessThanOrEqual(26)
    expect(short).toContain("...")
    expect(short.endsWith("@example.com")).toBe(true)
  })
})
