#!/usr/bin/env node
/**
 * Print guide: for every published design, the file the shop owner has to supply and
 * a picture of the exact rectangle of the product photo that file covers.
 *
 *   node tools/catalog/print-guide.mjs [--out logs/print-guide] [--uid wreath,garden]
 *
 * Writes <out>/<design>__<template>.jpg, <out>/files.csv and <out>/sheet-N.jpg.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  buildPreviewSvgString,
  parseFontMetrics,
  printArtKeysFor,
  printSizesOf,
  resolvePrintArtSpec,
  resolvePrintSpec,
} from "../../packages/personalizer/dist/esm/index.js"
import { resolvePersonaliserConfig } from "./lib.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const DATA = join(ROOT, "data")
const backendRequire = createRequire(join(ROOT, "apps/backend/package.json"))
const sharp = backendRequire("sharp")
const { Resvg } = backendRequire("@resvg/resvg-js")

const arg = (name) => {
  const at = process.argv.indexOf(name)
  return at > 0 ? process.argv[at + 1] : undefined
}
const out = resolve(ROOT, arg("--out") || "logs/print-guide")
const only = arg("--uid")?.split(",")
mkdirSync(out, { recursive: true })

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"))
const templates = new Map(
  readdirSync(join(DATA, "templates"))
    .filter((f) => f.endsWith(".json"))
    .map((f) => readJson(join(DATA, "templates", f)))
    .map((t) => [t.handle, t])
)
const designs = readdirSync(join(DATA, "designs"))
  .filter((f) => f.endsWith(".json"))
  .flatMap((f) => {
    const parsed = readJson(join(DATA, "designs", f))
    return Array.isArray(parsed) ? parsed : parsed.designs
  })
  // A "text-only" design prints only what the shopper adds, so the designer owes it no file.
  .filter((d) => d.status === "ready" && d.print_mode !== "text-only" && (!only || only.includes(d.uid)))

const FONTS = {
  script: ["Great Vibes", "great-vibes.ttf"],
  serif: ["Playfair Display", "playfair-display.ttf"],
  hand: ["Caveat", "caveat.ttf"],
  sans: ["DM Sans", "dm-sans.ttf"],
}
const fontFiles = []
const measurers = {}
const families = {}
for (const [key, [family, file]] of Object.entries(FONTS)) {
  const path = join(DATA, "fonts", file)
  fontFiles.push(path)
  measurers[key] = parseFontMetrics(readFileSync(path), family).measureTextWidth
  families[key] = family
}
const inline = (src) => {
  const clean = src.replace(/^\/+/, "")
  const type = /\.png$/i.test(clean) ? "png" : /\.webp$/i.test(clean) ? "webp" : "jpeg"
  return `data:image/${type};base64,${readFileSync(join(DATA, clean)).toString("base64")}`
}

const rows = [["design", "product", "print_art key", "file to supply", "width px", "height px", "printed size", "leave empty (the site prints these)"]]
const tiles = []
for (const design of designs) {
  for (const handle of design.templates) {
    const tpl = templates.get(handle)
    const config = resolvePersonaliserConfig(tpl.personaliser_config, design.overrides, handle, tpl.version)
    const specs = printSizesOf(tpl.print_area).map((size) => ({
      size,
      ...resolvePrintSpec(config, tpl.print_area, size),
    }))
    const art = resolvePrintArtSpec(config, tpl.print_area)
    const keys = printArtKeysFor(config, handle)
    for (const key of keys) {
      rows.push([
        design.uid,
        tpl.name,
        key,
        `print/${design.uid}${key.includes("@") ? `-${key.split("@")[1]}` : ""}.png`,
        art.widthPx,
        art.heightPx,
        specs.map((s) => `${s.size || "one size"}: ${s.width_in} x ${s.height_in} in`).join("; "),
        (config.fields || []).filter((f) => f.type === "text" || f.type === "photo").map((f) => f.label).join("; "),
      ])
    }

    const layouts = config.stage?.layouts
    const layoutKeys = layouts ? Object.keys(layouts.by) : [null]
    const count = layoutKeys[layoutKeys.length - 1]
    const answers = { ...(design.sample_values || {}) }
    if (count !== null) answers[layouts.field] = Number(count)
    for (const f of config.fields || []) {
      // Fill every text field to its limit: the widest thing a customer can print.
      if (f.type === "text") answers[f.id] = "Wm".repeat(60).slice(0, f.max || 20)
    }
    let svg = buildPreviewSvgString(config, answers, {
      printArea: tpl.print_area,
      fontMeasurers: measurers,
      fontFamilyOverrides: families,
      baseImage: undefined,
      choiceImageUrlResolver: inline,
    })
    svg = svg.replace(/href="\/?([^"]*?img\/[^"]+)"/g, (_, p) => `href="${inline(p.slice(p.indexOf("img/")))}"`)
    const boxes = specs
      .map((s, i) => {
        const c = ["#0a7d32", "#c2410c", "#1d4ed8"][i % 3]
        return `<rect x="${s.box.x * 10}" y="${s.box.y * 10}" width="${s.box.w * 10}" height="${s.box.h * 10}" fill="none" stroke="${c}" stroke-width="5"/>`
      })
      .join("")
    svg = svg.replace("viewBox=\"0 0 1000 1000\"", 'viewBox="-300 -80 1600 1160"')
    svg = svg.replace("</svg>", `${boxes}</svg>`)
    const label = `${design.uid} / ${handle}  ${specs.map((s) => `${s.width_in}x${s.height_in}`).join("  ")}`
    const png = new Resvg(svg, {
      fitTo: { mode: "width", value: 640 },
      background: "#ffffff",
      font: { fontFiles, loadSystemFonts: false },
    })
      .render()
      .asPng()
    const caption = new Resvg(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 30"><text x="8" y="21" font-family="DM Sans" font-size="18">${label}</text></svg>`,
      { fitTo: { mode: "width", value: 640 }, background: "#ffffff", font: { fontFiles, loadSystemFonts: false } }
    )
      .render()
      .asPng()
    const tile = await sharp(png).extend({ top: 30, background: "#ffffff" }).composite([{ input: caption, top: 0, left: 0 }]).jpeg({ quality: 85 }).toBuffer()
    writeFileSync(join(out, `${design.uid}__${handle}.jpg`), tile)
    tiles.push(tile)
  }
}
writeFileSync(
  join(out, "files.csv"),
  rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\n") + "\n"
)
const meta = await sharp(tiles[0]).metadata()
for (let i = 0; i < tiles.length; i += 9) {
  await sharp({ create: { width: 640 * 3, height: meta.height * 3, channels: 3, background: "#ffffff" } })
    .composite(tiles.slice(i, i + 9).map((input, n) => ({ input, left: (n % 3) * 640, top: Math.floor(n / 3) * meta.height })))
    .jpeg({ quality: 85 })
    .toFile(join(out, `sheet-${i / 9}.jpg`))
}
console.log(`${rows.length - 1} print files for ${designs.length} designs. Guide: ${out}`)
