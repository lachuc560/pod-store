import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import {
  applyOverrides,
  buildPreviewSvgString,
  checkCanonicalPersonaliserData,
  computeConfigFingerprint,
  computeMaxAllowedTextWidth,
  cutBackground,
  DEFAULT_TEXT_MAX_LENGTH,
  formatAnswersSummary,
  isSafeAssetPath,
  resolveAssetUrl,
  resolveEffectiveLayer,
  resolveStageBaseImage,
  resolveStageLayout,
  resolveVisibleFields,
  sanitizeText,
  sha256Hex,
  svgNum,
  validatePersonaliserConfig,
  validatePersonaliserData,
  type PersonaliserConfig,
} from "./index.js"

const BASE_CONFIG: PersonaliserConfig = {
  title: "Make it yours",
  version: 1,
  stage: {
    image: "img/mug-count-2.jpg",
    ratio: 1,
    area: { x: 0, y: 0, w: 100, h: 100 },
    layouts: {
      field: "count",
      by: {
        "2": {
          image: "img/mug-count-2.jpg",
          layers: {
            n1: { x: 35, y: 70 },
            n2: { x: 65, y: 70 },
          },
        },
        "3": {
          image: "img/mug-count-3.jpg",
          layers: {
            n1: { x: 25, y: 72 },
            n2: { x: 50, y: 72 },
            n3: { x: 75, y: 72 },
          },
        },
      },
    },
  },
  fields: [
    {
      id: "heading",
      type: "text",
      label: "Headline",
      max: 16,
      required: true,
      layer: { x: 50, y: 30, size: 6, maxWidth: 48, font: "script", colorFrom: "ink" },
    },
    {
      id: "subtitle",
      type: "text",
      label: "Year or note",
      max: 14,
      required: false,
      layer: { x: 50, y: 38, size: 3, maxWidth: 36, font: "sans" },
    },
    {
      id: "count",
      type: "count",
      label: "How many names?",
      min: 1,
      max: 4,
      default: 2,
    },
    {
      id: "n1",
      type: "text",
      label: "First name",
      max: 10,
      required: true,
      when: { field: "count", min: 1 },
      layer: { x: 50, y: 70, size: 4, maxWidth: 20, font: "hand" },
    },
    {
      id: "n2",
      type: "text",
      label: "Second name",
      max: 10,
      required: true,
      when: { field: "count", min: 2 },
      layer: { x: 50, y: 70, size: 4, maxWidth: 20, font: "hand" },
    },
    {
      id: "n3",
      type: "text",
      label: "Third name",
      max: 10,
      required: true,
      when: { field: "count", min: 3 },
      layer: { x: 50, y: 70, size: 4, maxWidth: 20, font: "hand" },
    },
    {
      id: "font",
      type: "list",
      label: "Lettering",
      options: [
        { label: "Script", value: "script" },
        { label: "Classic serif", value: "serif" },
      ],
    },
    {
      id: "ink",
      type: "choice",
      display: "swatch",
      label: "Ink color",
      options: [
        { label: "Ink black", value: "#2b2623" },
        { label: "Berry", value: "#8c2f39" },
      ],
    },
    {
      id: "custom_note",
      type: "text",
      label: "Berry edition note",
      max: 20,
      required: true,
      when: { field: "ink", equals: "#8c2f39" },
    },
  ],
}

describe("packages/personalizer validation", () => {
  it("accepts valid data for all visible required fields and omits hidden conditional fields", () => {
    const res = validatePersonaliserData(BASE_CONFIG, {
      heading: "Grandma's Crew",
      count: 2,
      n1: "Emma",
      n2: "Noah",
      n3: "Should be ignored because hidden",
      font: [0, "script"],
      ink: [0, "#2b2623"],
    })
    expect(res.valid).toBe(true)
    expect(res.errors).toEqual({})
    expect(res.normalizedData.heading).toBe("Grandma's Crew")
    expect(res.normalizedData.n1).toBe("Emma")
    expect(res.normalizedData.n2).toBe("Noah")
    expect(res.normalizedData.n3).toBeUndefined()
    expect(res.normalizedData.custom_note).toBeUndefined()
  })

  it("rejects missing required fields and text exceeding max length", () => {
    const missing = validatePersonaliserData(BASE_CONFIG, {
      count: 2,
      n1: "Emma",
      font: [0, "script"],
      ink: [0, "#2b2623"],
    })
    expect(missing.valid).toBe(false)
    expect(missing.missing).toContain("heading")
    expect(missing.missing).toContain("n2")

    const tooLong = validatePersonaliserData(BASE_CONFIG, {
      heading: "This headline is way too long for the field",
      count: 1,
      n1: "Emma",
      font: [0, "script"],
      ink: [0, "#2b2623"],
    })
    expect(tooLong.valid).toBe(false)
    expect(tooLong.errors.heading).toContain("16 characters or fewer")
  })

  it("strips unprintable pictographs in sanitizeText and rejects strings that become empty", () => {
    const raw = `Emma \uD83D\uDE00`
    const cleaned = sanitizeText(raw)
    expect(cleaned.stripped).toBe(true)
    expect(cleaned.value.trim()).toBe("Emma")

    const onlySymbol = validatePersonaliserData(BASE_CONFIG, {
      heading: "\uD83D\uDE00",
      count: 1,
      n1: "Emma",
      font: [0, "script"],
      ink: [0, "#2b2623"],
    })
    expect(onlySymbol.valid).toBe(false)
    expect(onlySymbol.errors.heading).toBeTruthy()
  })

  it("validates photo fields strictly: accepts server upload id and rejects data URLs", () => {
    const photoCfg: PersonaliserConfig = {
      title: "Photo frame",
      fields: [
        {
          id: "photo",
          type: "photo",
          label: "Family photo",
          required: true,
          later: true,
          cutout: true,
          layer: { x: 10, y: 10, w: 80, h: 60, shape: "rounded" },
        },
      ],
    }

    const withDataUrl = validatePersonaliserData(photoCfg, {
      photo: { id: "data:image/png;base64,iVBORw0KGgo=", zoom: 1, x: 0, y: 0 },
    })
    expect(withDataUrl.valid).toBe(false)
    expect(withDataUrl.errors.photo).toBeTruthy()

    const withUploadId = validatePersonaliserData(photoCfg, {
      photo: { id: "pod-upload-9f8e7d6c5b4a", zoom: 1.5, x: 0.25, y: -0.1, cut: true },
    })
    expect(withUploadId.valid).toBe(true)
    expect(withUploadId.normalizedData.photo).toEqual({
      id: "pod-upload-9f8e7d6c5b4a",
      zoom: 1.5,
      x: 0.25,
      y: -0.1,
      cut: true,
    })

    const withLater = validatePersonaliserData(photoCfg, { photo: "later" })
    expect(withLater.valid).toBe(true)
    expect(withLater.normalizedData.photo).toBe("later")
  })
})

describe("packages/personalizer conditional fields", () => {
  it("shows and requires conditional fields when count min and choice equals match", () => {
    const vis2 = resolveVisibleFields(BASE_CONFIG, { count: 2, ink: [0, "#2b2623"] }).map(
      (f) => f.id
    )
    expect(vis2).toContain("n1")
    expect(vis2).toContain("n2")
    expect(vis2).not.toContain("n3")
    expect(vis2).not.toContain("custom_note")

    const vis3Berry = resolveVisibleFields(BASE_CONFIG, { count: 3, ink: [1, "#8c2f39"] }).map(
      (f) => f.id
    )
    expect(vis3Berry).toContain("n3")
    expect(vis3Berry).toContain("custom_note")

    const failWhenMissingConditional = validatePersonaliserData(BASE_CONFIG, {
      heading: "Our Family",
      count: 3,
      n1: "Emma",
      n2: "Noah",
      font: [0, "script"],
      ink: [1, "#8c2f39"],
    })
    expect(failWhenMissingConditional.valid).toBe(false)
    expect(failWhenMissingConditional.missing).toContain("n3")
    expect(failWhenMissingConditional.missing).toContain("custom_note")
  })
})

describe("packages/personalizer layouts by count", () => {
  it("switches stage image and per-field layer positions by count and falls back cleanly", () => {
    const layout2 = resolveStageLayout(BASE_CONFIG, { count: 2 })
    expect(layout2?.image).toBe("img/mug-count-2.jpg")
    const n1Field = BASE_CONFIG.fields.find((f) => f.id === "n1")!
    expect(resolveEffectiveLayer(n1Field, layout2)?.x).toBe(35)

    const layout3 = resolveStageLayout(BASE_CONFIG, { count: 3 })
    expect(layout3?.image).toBe("img/mug-count-3.jpg")
    expect(resolveEffectiveLayer(n1Field, layout3)?.x).toBe(25)

    const layout4 = resolveStageLayout(BASE_CONFIG, { count: 4 })
    expect(layout4).toBeNull()
    expect(resolveEffectiveLayer(n1Field, layout4)?.x).toBe(50)
  })
})

describe("packages/personalizer fingerprint & overrides", () => {
  it("produces identical 16-char SHA-256 hex fingerprint regardless of key order and covers template handle & version", () => {
    expect(sha256Hex("abc")).toBe(createHash("sha256").update("abc").digest("hex"))

    const reordered: Record<string, unknown> = {
      fields: BASE_CONFIG.fields,
      version: BASE_CONFIG.version,
      stage: {
        area: { h: 100, w: 100, y: 0, x: 0 },
        layouts: BASE_CONFIG.stage?.layouts,
        ratio: 1,
        image: "img/mug-count-2.jpg",
      },
      title: BASE_CONFIG.title,
    }
    const fp1 = computeConfigFingerprint(BASE_CONFIG, { templateHandle: "mug", templateVersion: 1 })
    const fp2 = computeConfigFingerprint(reordered, { templateHandle: "mug", templateVersion: 1 })
    expect(fp1).toMatch(/^[0-9a-f]{16}$/)
    expect(fp1).toBe(fp2)

    // Changing template version or handle changes fingerprint (A35, A36)
    const fpDiffVer = computeConfigFingerprint(BASE_CONFIG, { templateHandle: "mug", templateVersion: 2 })
    const fpDiffHandle = computeConfigFingerprint(BASE_CONFIG, { templateHandle: "tumbler", templateVersion: 1 })
    expect(fpDiffVer).not.toBe(fp1)
    expect(fpDiffHandle).not.toBe(fp1)

    const overridden = applyOverrides(BASE_CONFIG, {
      fields: { heading: { max: 24 } },
    }, "mug", 1)
    const fp3 = computeConfigFingerprint(overridden)
    expect(fp3).not.toBe(fp1)
  })
})

describe("packages/personalizer T04-fixes security and integrity invariants", () => {
  it("enforces dependency-ordered conditions and ignores hidden controller values (A28-A30)", () => {
    const chained: PersonaliserConfig = {
      title: "Chained",
      fields: [
        {
          id: "detail",
          type: "text",
          label: "Detail",
          required: true,
          when: { field: "sub_mode", equals: "custom" },
        },
        {
          id: "sub_mode",
          type: "choice",
          label: "Sub mode",
          required: true,
          when: { field: "mode", equals: "advanced" },
          options: [
            { label: "Standard", value: "std" },
            { label: "Custom", value: "custom" },
          ],
        },
        {
          id: "mode",
          type: "choice",
          label: "Mode",
          required: true,
          options: [
            { label: "Basic", value: "basic" },
            { label: "Advanced", value: "advanced" },
          ],
        },
      ],
    }

    // Even if raw input includes hidden sub_mode="custom", mode="basic" hides sub_mode so detail stays hidden
    const basicRes = validatePersonaliserData(chained, {
      mode: [0, "basic"],
      sub_mode: [1, "custom"],
    })
    expect(basicRes.valid).toBe(true)
    expect(basicRes.normalizedData).toEqual({ mode: [0, "basic"] })

    // When mode="advanced" and sub_mode="custom", detail is required even though declared earlier
    const advMissing = validatePersonaliserData(chained, {
      mode: [1, "advanced"],
      sub_mode: [1, "custom"],
    })
    expect(advMissing.valid).toBe(false)
    expect(advMissing.missing).toContain("detail")
  })

  it("rejects unknown condition fields, dependency cycles, bad field ids, and external asset URLs (A14-A18, A28)", () => {
    const unknownRef = validatePersonaliserConfig({
      fields: [
        { id: "a", type: "text", label: "A", when: { field: "ghost", equals: "x" } },
      ],
    })
    expect(unknownRef.ok).toBe(false)

    const cycle = validatePersonaliserConfig({
      fields: [
        { id: "a", type: "text", label: "A", when: { field: "b", equals: "1" } },
        { id: "b", type: "text", label: "B", when: { field: "a", equals: "1" } },
      ],
    })
    expect(cycle.ok).toBe(false)

    const badId = validatePersonaliserConfig({
      fields: [{ id: "Bad-ID", type: "text", label: "Bad" }],
    })
    expect(badId.ok).toBe(false)

    const externalImg = validatePersonaliserConfig({
      stage: { image: "https://evil.example/a.png" },
      fields: [{ id: "name", type: "text", label: "Name" }],
    })
    expect(externalImg.ok).toBe(false)
    expect(resolveAssetUrl("https://evil.example/a.png")).toBe("")
    expect(resolveAssetUrl("//evil.example/a.png")).toBe("")
    expect(resolveAssetUrl("img/safe.jpg")).toBe("/img/safe.jpg")
  })

  it("enforces strict count integers and strict choice matching without contradictory fallback (A31, A32)", () => {
    const badCountStr = validatePersonaliserData(BASE_CONFIG, {
      heading: "Hi",
      count: "2" as unknown as number,
      n1: "A",
      n2: "B",
      font: [0, "script"],
      ink: [0, "#2b2623"],
    })
    expect(badCountStr.valid).toBe(false)
    expect(badCountStr.errors.count).toBeTruthy()

    const badCountBool = validatePersonaliserData(BASE_CONFIG, {
      heading: "Hi",
      count: true as unknown as number,
      n1: "A",
      font: [0, "script"],
      ink: [0, "#2b2623"],
    })
    expect(badCountBool.valid).toBe(false)
    expect(badCountBool.errors.count).toBeTruthy()

    const badChoiceConflict = validatePersonaliserData(BASE_CONFIG, {
      heading: "Hi",
      count: 1,
      n1: "A",
      font: [0, "serif"] as unknown as [number, string],
      ink: [0, "#2b2623"],
    })
    expect(badChoiceConflict.valid).toBe(false)
    expect(badChoiceConflict.errors.font).toBeTruthy()

    const badChoiceExtra = validatePersonaliserData(BASE_CONFIG, {
      heading: "Hi",
      count: 1,
      n1: "A",
      font: [0, "script", "extra"] as unknown as [number, string],
      ink: [0, "#2b2623"],
    })
    expect(badChoiceExtra.valid).toBe(false)
    expect(badChoiceExtra.errors.font).toBeTruthy()
  })

  it("enforces shared default text length, size limits, canonical data check, svgNum, and per-variant stage images (A01, A06, A14, A34, A53)", () => {
    expect(DEFAULT_TEXT_MAX_LENGTH).toBe(20)

    const defaultLenCfg: PersonaliserConfig = {
      fields: [{ id: "note", type: "text", label: "Note", required: true }],
    }
    expect(validatePersonaliserData(defaultLenCfg, { note: "a".repeat(21) }).valid).toBe(false)
    expect(validatePersonaliserData(defaultLenCfg, { note: "a".repeat(20) }).valid).toBe(true)

    const res = validatePersonaliserData(defaultLenCfg, { note: "  Hello  " })
    expect(res.valid).toBe(true)
    expect(checkCanonicalPersonaliserData({ note: "  Hello  " }, res.normalizedData).ok).toBe(true)
    expect(checkCanonicalPersonaliserData({ note: "Hello", extra: "bad" }, res.normalizedData).ok).toBe(false)
    expect(checkCanonicalPersonaliserData({ note: "Hello \uD83D\uDE00" }, res.normalizedData).ok).toBe(false)

    // Oversized _data (> 8 KB) rejected
    const huge = validatePersonaliserData(defaultLenCfg, { note: "x".repeat(9000) })
    expect(huge.valid).toBe(false)

    // svgNum rejects NaN / Infinity
    expect(() => svgNum(Number.NaN)).toThrow(RangeError)
    expect(() => svgNum(Number.POSITIVE_INFINITY)).toThrow(RangeError)
    expect(svgNum(12.34567)).toBe("12.3457")

    // Per-variant stage image (A53)
    const variantCfg: PersonaliserConfig = {
      stage: {
        image: "img/default-blank.jpg",
        variants: {
          "color=navy": "img/navy-blank.jpg",
          "black": "img/black-blank.jpg",
        },
      },
      fields: [{ id: "name", type: "text", label: "Name" }],
    }
    expect(resolveStageBaseImage(variantCfg, {}, { Color: "Navy" })).toBe("/img/navy-blank.jpg")
    expect(resolveStageBaseImage(variantCfg, {}, { Color: "Black", Size: "L" })).toBe("/img/black-blank.jpg")
    expect(resolveStageBaseImage(variantCfg, {}, { Color: "White" })).toBe("/img/default-blank.jpg")
  })
})

describe("packages/personalizer cutout, bounds, and summary", () => {
  it("removes a uniform white background around a dark subject and rejects noisy edges", () => {
    const w = 40
    const h = 40
    const solid = new Uint8ClampedArray(w * h * 4)
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const i = (y * w + x) * 4
        const inSubject = x >= 12 && x <= 28 && y >= 12 && y <= 28
        solid[i] = inSubject ? 30 : 250
        solid[i + 1] = inSubject ? 40 : 250
        solid[i + 2] = inSubject ? 50 : 250
        solid[i + 3] = 255
      }
    }
    expect(cutBackground(solid, w, h)).toBe(true)
    // Corner pixel is transparent; centre subject pixel stays opaque
    expect(solid[3]).toBe(0)
    expect(solid[(20 * w + 20) * 4 + 3]).toBe(255)

    // Busy high-variance edges must be rejected cleanly
    const noisy = new Uint8ClampedArray(w * h * 4)
    for (let i = 0; i < w * h; i += 1) {
      noisy[i * 4] = (i * 97) % 256
      noisy[i * 4 + 1] = (i * 53) % 256
      noisy[i * 4 + 2] = (i * 193) % 256
      noisy[i * 4 + 3] = 255
    }
    expect(cutBackground(noisy, w, h)).toBe(false)
  })

  it("constrains text width within printArea and formats plain-word answers summary", () => {
    const maxW = computeMaxAllowedTextWidth(
      { x: 50, y: 50, maxWidth: 90, align: "middle" },
      1000,
      0,
      1000,
      { x: 15, y: 15, w: 70, h: 70 }
    )
    expect(maxW).toBeLessThanOrEqual(700)

    const summary = formatAnswersSummary(BASE_CONFIG, {
      heading: "The Parkers",
      count: 2,
      n1: "Emma",
      n2: "Noah",
      font: [1, "serif"],
      ink: [0, "#2b2623"],
    })
    expect(summary).toEqual([
      { fieldId: "heading", label: "Headline", value: "The Parkers" },
      { fieldId: "count", label: "How many names?", value: "2" },
      { fieldId: "n1", label: "First name", value: "Emma" },
      { fieldId: "n2", label: "Second name", value: "Noah" },
      { fieldId: "font", label: "Lettering", value: "Classic serif" },
      { fieldId: "ink", label: "Ink color", value: "Ink black" },
    ])

    const svg = buildPreviewSvgString(BASE_CONFIG, {
      heading: "The Parkers",
      count: 2,
      n1: "Emma",
      n2: "Noah",
      font: [1, "serif"],
      ink: [0, "#2b2623"],
    })
    expect(svg).toContain("<svg")
    expect(svg).toContain("The Parkers")
    expect(svg).toContain("/img/mug-count-2.jpg")
  })

  it("allows /static/ mockup paths in isSafeAssetPath while blocking traversal", () => {
    expect(isSafeAssetPath("/static/catalog-mockup-1.jpg")).toBe(true)
    expect(isSafeAssetPath("static/catalog-mockup-1.jpg")).toBe(true)
    expect(isSafeAssetPath("/static/../secret.jpg")).toBe(false)
    expect(isSafeAssetPath("javascript:alert(1)")).toBe(false)
  })
})
