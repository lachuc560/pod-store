import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import {
  buildPreviewSvgString,
  fitTextToWidth,
  parseFontMetrics,
  resolveFontTtfUrl,
  resolveLayerMinFontSize,
  type PersonaliserConfig,
} from "./index.js"

const FONTS_DIR = resolve(process.cwd(), "../../data/fonts")

function loadRepoFont(filename: string) {
  const buf = readFileSync(resolve(FONTS_DIR, filename))
  return parseFontMetrics(buf, filename)
}

describe("glyph-width text fitting (T04 carry-over)", () => {
  it("measures real glyph widths from data/fonts/*.ttf and distinguishes narrow vs wide glyphs", () => {
    const serif = loadRepoFont("playfair-display.ttf")
    const script = loadRepoFont("great-vibes.ttf")
    const sans = loadRepoFont("dm-sans.ttf")
    const hand = loadRepoFont("caveat.ttf")

    const narrow = serif.measureTextWidth("iiiiii", 70)
    const wide = serif.measureTextWidth("WWWWWW", 70)
    expect(wide).toBeGreaterThan(narrow * 2)

    expect(script.measureTextWidth("The Miller Family", 70)).toBeGreaterThan(0)
    expect(sans.measureTextWidth("Est. 2026", 48)).toBeGreaterThan(0)
    expect(hand.measureTextWidth("Best Mom Ever", 54)).toBeGreaterThan(0)
  })

  it("shrinks smoothly down to minSize, never shrinks below minSize, and flags overflow for manual review", () => {
    const serif = loadRepoFont("playfair-display.ttf")

    // Short text fits at full baseSize
    const shortFit = fitTextToWidth({
      text: "Emma",
      baseSize: 70,
      minSize: 38,
      maxWidth: 420,
      measurer: serif.measureTextWidth,
    })
    expect(shortFit.fits).toBe(true)
    expect(shortFit.overflowed).toBe(false)
    expect(shortFit.needsManualReview).toBe(false)
    expect(shortFit.fittedSize).toBe(70)
    expect(shortFit.usedRealGlyphMetrics).toBe(true)

    // Medium text shrinks within [minSize, baseSize]
    const mediumFit = fitTextToWidth({
      text: "The Anderson Family",
      baseSize: 70,
      minSize: 30,
      maxWidth: 400,
      measurer: serif.measureTextWidth,
    })
    expect(mediumFit.fits).toBe(true)
    expect(mediumFit.overflowed).toBe(false)
    expect(mediumFit.fittedSize).toBeLessThan(70)
    expect(mediumFit.fittedSize).toBeGreaterThanOrEqual(30)
    expect(mediumFit.measuredWidth).toBeLessThanOrEqual(400.5)

    // Very wide text cannot fit at minSize: must clamp to minSize and flag manual review
    const overflowFit = fitTextToWidth({
      text: "WWWWWWWWWWWWWWWWWW",
      baseSize: 70,
      minSize: 38,
      maxWidth: 300,
      measurer: serif.measureTextWidth,
    })
    expect(overflowFit.fittedSize).toBe(38)
    expect(overflowFit.fits).toBe(false)
    expect(overflowFit.overflowed).toBe(true)
    expect(overflowFit.needsManualReview).toBe(true)
  })

  it("flags manual review when text hits max length even if glyphs fit visually", () => {
    const sans = loadRepoFont("dm-sans.ttf")
    const fit = fitTextToWidth({
      text: "123456789012345678",
      baseSize: 40,
      minSize: 20,
      maxWidth: 900,
      maxLength: 18,
      measurer: sans.measureTextWidth,
    })
    expect(fit.fits).toBe(true)
    expect(fit.overflowed).toBe(false)
    expect(fit.hitMaxLength).toBe(true)
    expect(fit.needsManualReview).toBe(true)
  })

  it("buildPreviewSvgString invokes the shared fitter and reports fit metadata via onTextFit", () => {
    const script = loadRepoFont("great-vibes.ttf")
    const cfg: PersonaliserConfig = {
      title: "Ornament",
      stage: { ratio: 1, area: { x: 0, y: 0, w: 100, h: 100 } },
      fonts: [{ key: "script", family: "Great Vibes", url: "/fonts/great-vibes.woff2" }],
      fields: [
        {
          id: "name",
          type: "text",
          label: "Name",
          max: 18,
          required: true,
          layer: { x: 50, y: 50, size: 7, minSize: 4, font: "script", color: "#2b2623", maxWidth: 30 },
        },
      ],
    }

    const recorded: Record<string, ReturnType<typeof fitTextToWidth>> = {}
    const svg = buildPreviewSvgString(
      cfg,
      { name: "WWWWWWWWWWWWWWWWWW" },
      {
        fontMeasurers: { script: script.measureTextWidth },
        onTextFit: (id, r) => {
          recorded[id] = r
        },
      }
    )

    expect(recorded.name).toBeDefined()
    expect(recorded.name.fittedSize).toBe(resolveLayerMinFontSize(cfg.fields[0].layer!, 1000, 70))
    expect(recorded.name.overflowed).toBe(true)
    expect(recorded.name.needsManualReview).toBe(true)
    expect(svg).toContain('font-size="40"')
    expect(resolveFontTtfUrl("/fonts/great-vibes.woff2")).toBe("/fonts/great-vibes.ttf")
  })
})
