import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { isQueryTruncated, QUERY_DISPLAY_MAX, truncateQueryForDisplay } from "../query-display"

describe("echoed search query", () => {
  it("leaves short queries alone (after collapsing whitespace)", () => {
    expect(truncateQueryForDisplay("  dog   mom mug ")).toBe("dog mom mug")
    expect(isQueryTruncated("dog mom mug")).toBe(false)
  })

  it("cuts a 200-character unbroken query to the limit with an ellipsis", () => {
    const q = "a".repeat(200)
    const shown = truncateQueryForDisplay(q)
    expect(shown).toBe(`${"a".repeat(QUERY_DISPLAY_MAX)}...`)
    expect(isQueryTruncated(q)).toBe(true)
  })

  it("prefers a nearby word boundary", () => {
    const q = `${"word ".repeat(30)}end`
    const shown = truncateQueryForDisplay(q)
    expect(shown.endsWith("word...")).toBe(true)
    expect(shown.length).toBeLessThanOrEqual(QUERY_DISPLAY_MAX + 3)
  })

  it("does not split a surrogate pair", () => {
    const q = "\u{20000}".repeat(70)
    const shown = truncateQueryForDisplay(q)
    expect(Array.from(shown.replace(/\.\.\.$/, "")).length).toBe(QUERY_DISPLAY_MAX)
  })

  it("heading and intro wrap long words instead of overflowing", () => {
    const css = readFileSync(resolve(__dirname, "../../components/ListingView.module.css"), "utf8")
    const title = css.slice(css.indexOf(".title {"), css.indexOf("}", css.indexOf(".title {")))
    const intro = css.slice(css.indexOf(".intro {"), css.indexOf("}", css.indexOf(".intro {")))
    expect(title).toContain("overflow-wrap: anywhere")
    expect(intro).toContain("overflow-wrap: anywhere")
  })
})
