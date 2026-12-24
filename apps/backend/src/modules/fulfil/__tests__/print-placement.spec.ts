import {
  applyOverrides,
  buildPreviewSvgString,
  printArtKeysFor,
  printSizesOf,
  resolvePrintArtPath,
  resolvePrintArtSpec,
  resolvePrintSpec,
  sizeFromVariantKey,
  type PersonaliserConfig,
  type PersonaliserData,
  type PrintArea,
} from "@pod-store/personalizer"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import sharp from "sharp"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  buildPrintFileFromSnapshot,
  loadTemplateFontBundle,
  measureOutsidePrintBox,
  runLargeRenderAlone,
} from "../print-builder"

const DATA_DIR = resolve(__dirname, "../../../../../../data")

interface Template {
  handle: string
  version: number
  print_area: PrintArea
  personaliser_config: PersonaliserConfig
}
interface Design {
  uid: string
  status: string
  templates: string[]
  overrides: Parameters<typeof applyOverrides>[1]
}

const readJson = <T>(path: string) => JSON.parse(readFileSync(path, "utf8")) as T
const template = (handle: string) => readJson<Template>(join(DATA_DIR, "templates", `${handle}.json`))
const published = readdirSync(join(DATA_DIR, "designs"))
  .filter((f) => f.endsWith(".json"))
  .flatMap((f) => readJson<Design[]>(join(DATA_DIR, "designs", f)))
  .filter((d) => d.status === "ready")

function resolved(uid: string): { tpl: Template; config: PersonaliserConfig } {
  const design = published.find((d) => d.uid === uid)!
  const tpl = template(design.templates[0])
  return {
    tpl,
    config: applyOverrides(tpl.personaliser_config, design.overrides, tpl.handle, tpl.version),
  }
}

/** Bounding box of the inked pixels, as a share of the file. */
async function inkBox(png: Buffer) {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  let [x0, y0, x1, y1] = [info.width, info.height, -1, -1]
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      if (data[(y * info.width + x) * 4 + 3] < 64) continue
      x0 = Math.min(x0, x)
      x1 = Math.max(x1, x)
      y0 = Math.min(y0, y)
      y1 = Math.max(y1, y)
    }
  }
  return {
    centerX: (x0 + x1) / 2 / info.width,
    centerY: (y0 + y1) / 2 / info.height,
    width: (x1 - x0) / info.width,
  }
}

describe("print placement: the file matches the product the customer saw", () => {
  let dir: string
  const previous = process.env.FULFIL_SIGNING_SECRET
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "print-placement-"))
    process.env.FULFIL_SIGNING_SECRET = "test_signing_secret_for_print_placement"
  })
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true })
    if (previous === undefined) delete process.env.FULFIL_SIGNING_SECRET
    else process.env.FULFIL_SIGNING_SECRET = previous
  })

  const build = (
    uid: string,
    answers: PersonaliserData,
    extra: Partial<Parameters<typeof buildPrintFileFromSnapshot>[1]> = {}
  ) => {
    const { tpl, config } = resolved(uid)
    return buildPrintFileFromSnapshot(null, {
      orderId: `order_${uid}`,
      lineItemId: `line_${uid}`,
      snapshot: {
        id: `snap_${uid}`,
        template_handle: tpl.handle,
        template_version: tpl.version,
        resolved_config: { ...config, print_area: tpl.print_area } as unknown as Record<string, unknown>,
        canonical_answers: answers as Record<string, unknown>,
      },
      printMode: "text-only",
      dataDir: DATA_DIR,
      devPrintDir: dir,
      maxPixelSide: 800,
      skipPrivateFileStore: true,
      ...extra,
    })
  }

  it("puts the name on the ornament face at the size shown, not the size of the whole photo", async () => {
    const { tpl, config } = resolved("wreath")
    const spec = resolvePrintSpec(config, tpl.print_area, "3 in")
    const file = await build("wreath", { name: "The Parkers" }, { variantKey: "Size=3 in" })
    const ink = await inkBox(file.pngBuffer)
    const layer = config.fields.find((f) => f.id === "name")!.layer!
    expect(ink.centerX).toBeCloseTo((layer.x! - spec.box.x) / spec.box.w, 1)
    expect(Math.abs(ink.centerY - (layer.y! - spec.box.y) / spec.box.h)).toBeLessThan(0.05)
    // Before the fix the whole photo was printed and this was the plain stage share.
    const stage = await build("wreath", { name: "The Parkers" }, { maxPixelSide: 800 })
    expect(stage.widthPx).toBe(800)
    expect(ink.width).toBeGreaterThan(0.36)
  })

  it("prints the shopper's photo and words on every own-photo product, inside the printed area", async () => {
    // Four colors, so a stretched, shifted or missing photo shows up in the pixels.
    const photo = await sharp({ create: { width: 1600, height: 1600, channels: 3, background: "#d02020" } })
      .composite([
        { input: { create: { width: 800, height: 800, channels: 3, background: "#2040d0" } }, left: 800, top: 0 },
        { input: { create: { width: 800, height: 800, channels: 3, background: "#20a040" } }, left: 0, top: 800 },
      ])
      .png()
      .toBuffer()
    const designs = published.filter((d) => d.uid.startsWith("photo-"))
    expect(designs.map((d) => d.uid).sort()).toEqual([
      "photo-blanket",
      "photo-mug",
      "photo-ornament",
      "photo-plaque",
      "photo-tshirt",
    ])

    for (const { uid } of designs) {
      const { tpl, config } = resolved(uid)
      const answers: PersonaliserData = {
        photo: { id: "podup_1", zoom: 1, x: 0, y: 0, cut: false },
        line1: "The Parkers",
        line2: "Summer at the lake",
      }
      for (const size of printSizesOf(tpl.print_area)) {
        const spec = resolvePrintSpec(config, tpl.print_area, size)
        const file = await build(
          uid,
          answers,
          {
            variantKey: size ? `Size=${size}` : null,
            env: { ...process.env, ASSET_SIGNING_SECRET: "test_signing_secret_for_print_placement" },
            loadPhotoBinary: async () => ({ buffer: photo, contentType: "image/png", width: 1600, height: 1600 }),
          }
        )
        const { data, info } = await sharp(file.pngBuffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
        const at = (xPct: number, yPct: number) => {
          const x = Math.round(((xPct - spec.box.x) / spec.box.w) * info.width)
          const y = Math.round(((yPct - spec.box.y) / spec.box.h) * info.height)
          return [...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4)]
        }
        const box = config.fields.find((f) => f.id === "photo")!.layer as Record<"x" | "y" | "w" | "h", number>
        const quarter = (qx: number, qy: number) => at(box.x + box.w * qx, box.y + box.h * qy)
        expect(quarter(0.25, 0.25), `${uid} ${size}`).toEqual([208, 32, 32, 255])
        expect(quarter(0.75, 0.25), `${uid} ${size}`).toEqual([32, 64, 208, 255])
        expect(quarter(0.25, 0.75), `${uid} ${size}`).toEqual([32, 160, 64, 255])
        // Nothing around the photo: the product's own color stays.
        expect(at(box.x - 0.6, box.y + box.h / 2)[3], `${uid} ${size}`).toBe(0)
        // A person looks at every photo; nothing else may be wrong with the file.
        expect(file.manualReviewReasons, `${uid} ${size}`).toContain(
          'Customer photo for "Your photo". Check it before printing.'
        )
        expect(file.manualReviewReasons.join(" "), `${uid} ${size}`).not.toMatch(/outside|below minimum|not be loaded/)
      }
    }
  }, 120_000)

  it("wraps a mug file around the mug: the pictured side sits three quarters along", async () => {
    const file = await build("garden", { heading: "Grandma's Garden" }, { variantKey: "Size=11 oz" })
    expect(file.widthPx / file.heightPx).toBeCloseTo(8.5 / 3.5, 1)
    const ink = await inkBox(file.pngBuffer)
    expect(Math.abs(ink.centerX - 0.75)).toBeLessThan(0.03)
    expect(ink.centerY).toBeLessThan(0.35)
    expect(file.manualReview).toBe(false)
  })

  it("uses the paper size of the ordered variant", async () => {
    const { tpl, config } = resolved("canvas")
    const px = (size: string) => {
      const s = resolvePrintSpec(config, tpl.print_area, size)
      return [s.widthPx, s.heightPx]
    }
    expect(px("8 x 12 in")).toEqual([2400, 3600])
    expect(px("12 x 16 in")).toEqual([3600, 4800])
    expect(px("16 x 24 in")).toEqual([4800, 7200])
    expect(sizeFromVariantKey("Color=Sand|Size=16 x 24 in")).toBe("16 x 24 in")
    expect(sizeFromVariantKey("Color=Sand")).toBeNull()
    const small = await build("canvas", {}, { variantKey: "Size=8 x 12 in" })
    expect(small.widthPx / small.heightPx).toBeCloseTo(8 / 12, 2)
  })

  it("holds a line for review when the box would cut the customer's text", async () => {
    const { tpl, config } = resolved("wreath")
    const broken = structuredClone(config)
    broken.stage!.print_box = { x: 60, y: 60, w: 20, h: 20 }
    const file = await build("wreath", {}, {
      snapshot: {
        id: "snap_cut",
        template_handle: tpl.handle,
        template_version: 1,
        resolved_config: { ...broken, print_area: tpl.print_area } as unknown as Record<string, unknown>,
        canonical_answers: { name: "The Parkers" },
      },
    })
    expect(file.manualReview).toBe(true)
    expect(file.manualReviewReasons.join(" ")).toMatch(/outside the printed area/)
  })

  it("lines the artwork up with the text in every size and refuses a file of another shape", async () => {
    const { tpl, config } = resolved("canvas")
    const art = resolvePrintArtSpec(config, tpl.print_area)
    const data = join(dir, "data")
    mkdirSync(join(data, "print"), { recursive: true })
    for (const part of ["fonts", "img"]) symlinkSync(join(DATA_DIR, part), join(data, part))
    // A mark drawn at stage point (50, 40).
    const dot = 80
    await sharp({
      create: { width: art.widthPx, height: art.heightPx, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .composite([
        {
          input: await sharp({ create: { width: dot, height: dot, channels: 4, background: "#ff0000" } }).png().toBuffer(),
          left: Math.round(((50 - art.box.x) / art.box.w) * art.widthPx - dot / 2),
          top: Math.round(((40 - art.box.y) / art.box.h) * art.heightPx - dot / 2),
        },
      ])
      .png()
      .toFile(join(data, "print/mark.png"))
    for (const size of printSizesOf(tpl.print_area)) {
      const spec = resolvePrintSpec(config, tpl.print_area, size)
      const file = await build("canvas", {}, {
        variantKey: `Size=${size}`,
        printMode: "art-and-text",
        printArtPath: "print/mark.png",
        dataDir: data,
      })
      const ink = await inkBox(file.pngBuffer)
      expect(Math.abs(ink.centerX - (50 - spec.box.x) / spec.box.w)).toBeLessThan(0.005)
      expect(Math.abs(ink.centerY - (40 - spec.box.y) / spec.box.h)).toBeLessThan(0.005)
    }
    await sharp({
      create: { width: art.heightPx, height: art.heightPx, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toFile(join(data, "print/square.png"))
    await expect(
      build("canvas", {}, { printMode: "art-and-text", printArtPath: "print/square.png", dataDir: data })
    ).rejects.toThrow(/does not have the shape/)
  }, 60_000)

  it("renders very large files one at a time, also after a failure", async () => {
    let active = 0
    let peak = 0
    const job = (fail: boolean) => () =>
      (async () => {
        peak = Math.max(peak, ++active)
        await new Promise((done) => setTimeout(done, 10))
        active -= 1
        if (fail) throw new Error("render failed")
        return "ok"
      })()
    const results = await Promise.allSettled([true, false, false].map((f) => runLargeRenderAlone(69_000_000, job(f))))
    expect(results.map((r) => r.status)).toEqual(["rejected", "fulfilled", "fulfilled"])
    expect(peak).toBe(1)
  })

  it("never prints the wrong number of flowers: each answer needs its own file", () => {
    const { config } = resolved("bunch")
    expect(printArtKeysFor(config, "mug")).toEqual(["mug@1", "mug@2", "mug@3", "mug@4", "mug@5", "mug@6"])
    const art = { mug: "print/any.png", "mug@3": "print/bunch-3.png" }
    expect(resolvePrintArtPath(config, { count: 3 }, art, "mug")).toBe("print/bunch-3.png")
    expect(resolvePrintArtPath(config, { count: 4 }, art, "mug")).toBeNull()
  })

  it("keeps the longest text a customer can type inside the print on every published design and size", () => {
    const failures: string[] = []
    let checked = 0
    for (const design of published) {
      for (const handle of design.templates) {
        const tpl = template(handle)
        const config = applyOverrides(tpl.personaliser_config, design.overrides, handle, tpl.version)
        if (config.fields.length === 0) continue
        const fonts = loadTemplateFontBundle(config, DATA_DIR)
        const layouts = config.stage?.layouts
        for (const key of layouts?.by ? Object.keys(layouts.by) : [null]) {
          const answers: PersonaliserData = {}
          for (const f of config.fields) {
            if (f.type === "text") answers[f.id] = "Wm".repeat(60).slice(0, f.max ?? 20)
          }
          if (key !== null) answers[layouts!.field] = Number(key)
          const svg = buildPreviewSvgString(config, answers, {
            printArea: tpl.print_area,
            fontMeasurers: fonts.measurers,
            fontFamilyOverrides: fonts.fontFamilyOverrides,
            transparentBackground: true,
          })
          for (const size of printSizesOf(tpl.print_area)) {
            checked += 1
            const cut = measureOutsidePrintBox(svg, resolvePrintSpec(config, tpl.print_area, size).box, fonts.fontFiles)
            if (cut > 0) failures.push(`${design.uid}/${handle} ${size ?? ""} ${key ?? ""}: ${(cut * 100).toFixed(1)}%`)
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(80)
    expect(failures).toEqual([])
  }, 60_000)
})
