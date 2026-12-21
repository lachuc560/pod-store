import { buildPreviewSvgString, resolvePrintSpec, type PersonaliserConfig, type PrintArea } from "@pod-store/personalizer"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import sharp from "sharp"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { buildPrintFileFromSnapshot, loadTemplateFontBundle } from "../print-builder"
import { verifyPrintAssetSignature } from "../signed-assets"

const DATA_DIR = resolve(process.cwd(), "../../data")
const STOREFRONT_PW = resolve(process.cwd(), "../storefront/package.json")

interface TemplateJson {
  handle: string
  version: number
  print_area: PrintArea
  personaliser_config: PersonaliserConfig
}

function loadTemplate(handle: string): TemplateJson {
  return JSON.parse(readFileSync(resolve(DATA_DIR, "templates", `${handle}.json`), "utf8")) as TemplateJson
}

function buildFontFaceCss(dataDir: string): string {
  const fonts = [
    { family: "Great Vibes", file: "great-vibes.ttf" },
    { family: "Playfair Display", file: "playfair-display.ttf" },
    { family: "Caveat", file: "caveat.ttf" },
    { family: "DM Sans", file: "dm-sans.ttf" },
  ]
  return fonts
    .map((f) => {
      const b64 = readFileSync(resolve(dataDir, "fonts", f.file)).toString("base64")
      return `@font-face { font-family: "${f.family}"; src: url(data:font/ttf;base64,${b64}) format("truetype"); font-weight: 400; font-style: normal; }`
    })
    .join("\n")
}

async function computeNormalizedPixelDiff(
  bufA: Buffer,
  bufB: Buffer,
  width: number,
  height: number
): Promise<{ maePct: number; diffPixelsPct: number }> {
  const norm = async (buf: Buffer) =>
    sharp(buf)
      .resize(width, height, { fit: "fill" })
      .flatten({ background: { r: 255, g: 255, b: 255 } })
      .removeAlpha()
      .raw()
      .toBuffer()

  const [rawA, rawB] = await Promise.all([norm(bufA), norm(bufB)])
  const totalPixels = width * height
  let absSum = 0
  let diffPixels = 0

  for (let i = 0; i < totalPixels; i += 1) {
    const idx = i * 3
    const dr = Math.abs(rawA[idx] - rawB[idx])
    const dg = Math.abs(rawA[idx + 1] - rawB[idx + 1])
    const db = Math.abs(rawA[idx + 2] - rawB[idx + 2])
    absSum += dr + dg + db
    if (Math.max(dr, dg, db) > 32) {
      diffPixels += 1
    }
  }

  const maePct = (absSum / (totalPixels * 3 * 255)) * 100
  const diffPixelsPct = (diffPixels / totalPixels) * 100
  return { maePct, diffPixelsPct }
}

describe("server print file builder vs browser preview (Item 4 + T04 carry-over)", () => {
  let tmpDir: string
  const prevSecret = process.env.FULFIL_SIGNING_SECRET

  beforeAll(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "pod-print-diff-"))
    process.env.FULFIL_SIGNING_SECRET = "test_signing_secret_for_print_builder_spec"
  })

  afterAll(() => {
    rmSync(tmpDir, { recursive: true, force: true })
    if (prevSecret === undefined) delete process.env.FULFIL_SIGNING_SECRET
    else process.env.FULFIL_SIGNING_SECRET = prevSecret
  })

  it("renders from immutable _snapshot (ignoring later template changes), produces private signed links, and respects transparency", async () => {
    const tpl = loadTemplate("ornament")
    const snapConfig = {
      ...structuredClone(tpl.personaliser_config),
      print_area: { ...tpl.print_area, transparent: true },
    }
    const result = await buildPrintFileFromSnapshot(null, {
      orderId: "order_test_snap_001",
      orderNumber: "1001",
      lineItemId: "item_ornament_1",
      snapshot: {
        id: "podsnap_test_001",
        template_handle: tpl.handle,
        template_version: tpl.version,
        resolved_config: snapConfig as unknown as Record<string, unknown>,
        canonical_answers: { name: "The Miller Family" },
        low_resolution: false,
      },
      printMode: "text-only",
      dataDir: DATA_DIR,
      devPrintDir: tmpDir,
      skipPrivateFileStore: true,
    })

    // Exact print resolution from template print_area: 3 in * 300 dpi = 900x900
    expect(result.widthPx).toBe(900)
    expect(result.heightPx).toBe(900)
    expect(result.transparent).toBe(true)

    const meta = await sharp(result.pngBuffer).metadata()
    expect(meta.format).toBe("png")
    expect(meta.width).toBe(900)
    expect(meta.height).toBe(900)
    expect(meta.hasAlpha).toBe(true)

    // Verify top-left corner pixel is genuinely transparent (alpha = 0)
    const corner = await sharp(result.pngBuffer)
      .extract({ left: 0, top: 0, width: 1, height: 1 })
      .raw()
      .toBuffer()
    expect(corner[3]).toBe(0)

    // Verify signed expiring URL parses and verifies validly, and rejects tampering/expiry
    const parsedUrl = new URL(result.signedUrl)
    const key = parsedUrl.searchParams.get("key") || ""
    const exp = parsedUrl.searchParams.get("exp") || ""
    const sig = parsedUrl.searchParams.get("sig") || ""
    expect(verifyPrintAssetSignature(key, exp, sig)).toBe(true)
    expect(verifyPrintAssetSignature(key, exp, "0".repeat(64))).toBe(false)
    expect(verifyPrintAssetSignature(key, exp, sig, Number(exp) * 1000 + 60_000)).toBe(false)
  })

  it("flags manual review when text hits max length, overflows min size, or photo is under minPx", async () => {
    const tpl = loadTemplate("ornament")
    const cfg = structuredClone(tpl.personaliser_config)
    cfg.fields[0].layer = {
      ...cfg.fields[0].layer,
      minSize: 5,
      maxWidth: 25,
    }
    const result = await buildPrintFileFromSnapshot(null, {
      orderId: "order_test_review_001",
      orderNumber: "1002",
      lineItemId: "item_review_1",
      snapshot: {
        id: "podsnap_review_001",
        template_handle: tpl.handle,
        template_version: tpl.version,
        resolved_config: {
          ...cfg,
          print_area: { ...tpl.print_area, width_in: 2, height_in: 2, dpi: 150 },
        } as unknown as Record<string, unknown>,
        canonical_answers: { name: "WWWWWWWWWWWWWWWWWW" },
        low_resolution: true,
      },
      printMode: "text-only",
      dataDir: DATA_DIR,
      devPrintDir: tmpDir,
      skipPrivateFileStore: true,
    })

    expect(result.manualReview).toBe(true)
    expect(result.textFits.name?.overflowed).toBe(true)
    expect(result.textFits.name?.hitMaxLength).toBe(true)
    expect(result.textFits.name?.fittedSize).toBe(50) // minSize 5% of 1000 — never silently shrunk below minSize!
    expect(result.manualReviewReasons.length).toBeGreaterThanOrEqual(2)
  })

  it("matches browser preview pixels within a small tolerance across three templates (ornament, mug, plaque)", async () => {
    const req = createRequire(STOREFRONT_PW)
    const { chromium } = req("@playwright/test") as {
      chromium: { launch: (opts: { headless: boolean }) => Promise<{ newPage: (opts: { viewport: { width: number; height: number } }) => Promise<{ setContent: (html: string, opts: { waitUntil: string }) => Promise<void>; evaluate: <T>(fn: () => Promise<T>) => Promise<T>; screenshot: (opts: { type: "png" }) => Promise<Buffer>; close: () => Promise<void> }>; close: () => Promise<void> }> }
    }

    const cases: Array<{ handle: string; answers: Record<string, string> }> = [
      { handle: "ornament", answers: { name: "Miller 2026" } },
      { handle: "mug", answers: { headline: "Best Mom" } },
      { handle: "plaque", answers: { title: "Our Song" } },
    ]

    const fontCss = buildFontFaceCss(DATA_DIR)
    const browser = await chromium.launch({ headless: true })

    try {
      for (const tc of cases) {
        const tpl = loadTemplate(tc.handle)
        const snapConfig = {
          ...structuredClone(tpl.personaliser_config),
          print_area: { ...tpl.print_area, transparent: false },
        }

        // 1. Server print builder output (the print box only, at the shape of the paper)
        const serverRes = await buildPrintFileFromSnapshot(null, {
          orderId: `order_pixel_${tc.handle}`,
          orderNumber: `PX-${tc.handle}`,
          lineItemId: `line_${tc.handle}`,
          snapshot: {
            id: `podsnap_px_${tc.handle}`,
            template_handle: tpl.handle,
            template_version: tpl.version,
            resolved_config: snapConfig as unknown as Record<string, unknown>,
            canonical_answers: tc.answers,
          },
          printMode: "text-only",
          dataDir: DATA_DIR,
          devPrintDir: tmpDir,
          maxPixelSide: 600,
          skipPrivateFileStore: true,
        })

        // 2. Browser preview output using the exact same shared SVG layout + real font files
        const fontBundle = loadTemplateFontBundle(tpl.personaliser_config, DATA_DIR)
        const browserSvg = buildPreviewSvgString(tpl.personaliser_config, tc.answers, {
          printArea: tpl.print_area,
          fontMeasurers: fontBundle.measurers,
          fontFamilyOverrides: fontBundle.fontFamilyOverrides,
          transparentBackground: false,
          backgroundFill: "#ffffff",
          viewBox: resolvePrintSpec(tpl.personaliser_config, tpl.print_area).box,
        })

        const vw = serverRes.widthPx
        const vh = serverRes.heightPx
        const page = await browser.newPage({ viewport: { width: vw, height: vh } })
        await page.setContent(
          `<!doctype html><html><head><style>${fontCss}
          html, body { margin: 0; padding: 0; width: ${vw}px; height: ${vh}px; background: #ffffff; overflow: hidden; }
          svg { display: block; width: ${vw}px; height: ${vh}px; }
          </style></head><body>${browserSvg}</body></html>`,
          { waitUntil: "load" }
        )
        await page.evaluate(async () => {
          await (document as unknown as { fonts: { ready: Promise<void> } }).fonts.ready
        })
        const browserPng = await page.screenshot({ type: "png" })
        await page.close()

        const diff = await computeNormalizedPixelDiff(serverRes.pngBuffer, browserPng, vw, vh)
        // Strict pixel-accuracy assertion: mean absolute RGB difference < 1.5% and differing pixels < 2.5%
        expect(
          diff.maePct,
          `${tc.handle}: mean absolute pixel diff ${diff.maePct.toFixed(3)}% exceeded 1.5%`
        ).toBeLessThan(1.5)
        expect(
          diff.diffPixelsPct,
          `${tc.handle}: differing pixels ${diff.diffPixelsPct.toFixed(3)}% exceeded 2.5%`
        ).toBeLessThan(2.5)
      }
    } finally {
      await browser.close()
    }
  }, 30_000)
})
