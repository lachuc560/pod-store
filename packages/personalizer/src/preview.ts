import {
  clamp,
  resolveAssetUrl,
  resolveEffectiveLayer,
  resolveOptionIndex,
  resolveStageBaseImage,
  resolveStageLayout,
  resolveVisibleFields,
} from "./logic.js"
import { createNullProtoMap, isSafeColor, validatePersonaliserConfig } from "./schema.js"
import {
  fitTextToWidth,
  resolveLayerMinFontSize,
  type FitTextResult,
  type GlyphWidthMeasurer,
} from "./text-fit-core.js"
import type {
  LayerConfig,
  PersonaliserConfig,
  PersonaliserData,
  PersonaliserField,
  PhotoDataValue,
  PrintArea,
  PrintBox,
} from "./types.js"

export const STAGE_W = 1000

const SAFE_ALIGN = new Set(["start", "middle", "end"])

export const FONT_STACKS: Record<string, string> = Object.assign(Object.create(null), {
  sans: 'var(--font-body-family, "DM Sans"), system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  serif: 'var(--font-serif-family, "Playfair Display"), Georgia, Cambria, "Times New Roman", serif',
  script: 'var(--font-script-family, "Great Vibes"), "Snell Roundhand", "Segoe Script", "Brush Script MT", cursive',
  hand: 'var(--font-hand-family, "Caveat"), "Bradley Hand", "Segoe Print", cursive',
  mono: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
})

/**
 * Formats every numeric SVG attribute through one strict helper that rejects NaN/Infinity.
 */
export function svgNum(value: unknown, label = "number"): string {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new RangeError(`Non-finite SVG coordinate for ${label}`)
  }
  const rounded = Math.round(value * 10000) / 10000
  return Object.is(rounded, -0) ? "0" : String(rounded)
}

export function escXml(s: string | number | null | undefined): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => {
    switch (c) {
      case "&":
        return "&amp;"
      case "<":
        return "&lt;"
      case ">":
        return "&gt;"
      case '"':
        return "&quot;"
      case "'":
        return "&#39;"
      default:
        return c
    }
  })
}

export function buildFontStackMap(config: PersonaliserConfig): Record<string, string> {
  const stacks = createNullProtoMap<string>()
  for (const [k, v] of Object.entries(FONT_STACKS)) {
    stacks[k] = v
  }
  for (const f of config.fonts || []) {
    if (!f.key || !f.family) continue
    const cleanFamily = f.family.replace(/["'<>\\;]/g, "").trim()
    if (!cleanFamily) continue
    const fallback = stacks[f.key] || FONT_STACKS.sans
    stacks[f.key] = `"${cleanFamily}", ${fallback}`
  }
  return stacks
}

/**
 * Computes the strict maximum horizontal span (in SVG stage coordinates) that a text layer
 * may occupy so it stays inside BOTH `layer.maxWidth` and the template `printArea`.
 */
export function computeMaxAllowedTextWidth(
  layer: LayerConfig,
  areaW: number,
  areaX: number,
  stageW: number,
  printArea?: PrintArea | null
): number {
  const declaredMaxW = ((layer.maxWidth ?? 80) / 100) * areaW
  const xInArea = ((layer.x ?? 50) / 100) * areaW
  const xAbs = areaX + xInArea
  const align = layer.align || "middle"

  const boundLeft = printArea ? (printArea.x / 100) * stageW : areaX
  const boundRight = printArea ? ((printArea.x + printArea.w) / 100) * stageW : areaX + areaW
  const pad = 2

  let maxWithinBounds = declaredMaxW
  if (align === "middle") {
    const distLeft = Math.max(0, xAbs - boundLeft - pad)
    const distRight = Math.max(0, boundRight - xAbs - pad)
    maxWithinBounds = Math.min(distLeft, distRight) * 2
  } else if (align === "start") {
    maxWithinBounds = Math.max(0, boundRight - xAbs - pad)
  } else if (align === "end") {
    maxWithinBounds = Math.max(0, xAbs - boundLeft - pad)
  }

  return Math.max(20, Math.min(declaredMaxW, maxWithinBounds))
}

export function shapeSvgMarkup(
  kind: LayerConfig["shape"] | undefined,
  b: { x: number; y: number; w: number; h: number }
): string {
  if (kind === "circle") {
    const r = Math.min(b.w, b.h) / 2
    return `<circle cx="${svgNum(b.x + b.w / 2, "cx")}" cy="${svgNum(b.y + b.h / 2, "cy")}" r="${svgNum(r, "r")}" />`
  }
  if (kind === "oval") {
    return `<ellipse cx="${svgNum(b.x + b.w / 2, "cx")}" cy="${svgNum(b.y + b.h / 2, "cy")}" rx="${svgNum(b.w / 2, "rx")}" ry="${svgNum(b.h / 2, "ry")}" />`
  }
  if (kind === "heart") {
    const { x, y, w, h } = b
    const n = (val: number) => svgNum(val, "heart")
    const d = `M ${n(x + w / 2)} ${n(y + h * 0.96)} C ${n(x + w * 0.08)} ${n(y + h * 0.66)} ${n(x)} ${n(y + h * 0.36)} ${n(x)} ${n(y + h * 0.28)} C ${n(x)} ${n(y + h * 0.1)} ${n(x + w * 0.14)} ${n(y)} ${n(x + w * 0.28)} ${n(y)} C ${n(x + w * 0.39)} ${n(y)} ${n(x + w * 0.46)} ${n(y + h * 0.07)} ${n(x + w / 2)} ${n(y + h * 0.15)} C ${n(x + w * 0.54)} ${n(y + h * 0.07)} ${n(x + w * 0.61)} ${n(y)} ${n(x + w * 0.72)} ${n(y)} C ${n(x + w * 0.86)} ${n(y)} ${n(x + w)} ${n(y + h * 0.1)} ${n(x + w)} ${n(y + h * 0.28)} C ${n(x + w)} ${n(y + h * 0.36)} ${n(x + w * 0.92)} ${n(y + h * 0.66)} ${n(x + w / 2)} ${n(y + h * 0.96)} Z`
    return `<path d="${d}" />`
  }
  if (kind === "arch") {
    const { x, y, w, h } = b
    const r = Math.min(w / 2, h * 0.45)
    const n = (val: number) => svgNum(val, "arch")
    const d = `M ${n(x)} ${n(y + h)} L ${n(x)} ${n(y + r)} A ${n(w / 2)} ${n(r)} 0 0 1 ${n(x + w)} ${n(y + r)} L ${n(x + w)} ${n(y + h)} Z`
    return `<path d="${d}" />`
  }
  const rx = kind === "rounded" ? Math.min(b.w, b.h) * 0.08 : 0
  return `<rect x="${svgNum(b.x, "x")}" y="${svgNum(b.y, "y")}" width="${svgNum(b.w, "width")}" height="${svgNum(b.h, "height")}"${rx ? ` rx="${svgNum(rx, "rx")}"` : ""} />`
}

export interface PreviewSvgOptions {
  baseImage?: string
  variantOptions?: Record<string, string> | null
  photoUrlResolver?: (id: string) => string
  choiceImageUrlResolver?: (src: string) => string
  printArea?: PrintArea | null
  title?: string
  idPrefix?: string
  fontMeasurers?: Record<string, GlyphWidthMeasurer> | null
  /**
   * When true, omits the stage background rect and product mockup base image so the SVG
   * contains only the print artwork layers (used for print-ready transparent PNG rendering).
   */
  transparentBackground?: boolean
  /**
   * Optional background fill when not transparent (defaults to "#f5f6f8").
   */
  backgroundFill?: string
  /**
   * When true, sets the SVG viewBox to the printArea sub-rectangle (or full stage if absent).
   */
  cropToPrintArea?: boolean
  /**
   * Exact rectangle of the stage to output, in percent (see `resolvePrintSpec`). Wins over
   * `cropToPrintArea`. `printArea` still drives text fitting, so print and preview match.
   */
  viewBox?: PrintBox | null
  /**
   * Optional explicit CSS font-family names by font key (used when rendering with embedded fonts
   * where CSS variables like `var(--font-body-family)` are not resolved by server SVG renderers).
   */
  fontFamilyOverrides?: Record<string, string> | null
  /**
   * Optional callback invoked for each rendered text layer with its exact fitting analysis.
   */
  onTextFit?: (fieldId: string, result: FitTextResult) => void
}

/**
 * Generates a standalone SVG preview markup string from a config + saved `_data` payload.
 * Every number passes through `svgNum` and every string is XML-escaped.
 */
export function buildPreviewSvgString(
  config: PersonaliserConfig,
  data: PersonaliserData,
  options: PreviewSvgOptions = {}
): string {
  const cfgCheck = validatePersonaliserConfig(config)
  if (!cfgCheck.ok) {
    throw new Error(`Cannot render invalid personalizer config: ${cfgCheck.errors[0]}`)
  }

  const ratio = config.stage?.ratio ?? 1
  const stageH = Math.round(STAGE_W / ratio)
  const areaCfg = config.stage?.area || { x: 0, y: 0, w: 100, h: 100 }
  const A = {
    x: (areaCfg.x / 100) * STAGE_W,
    y: (areaCfg.y / 100) * stageH,
    w: (areaCfg.w / 100) * STAGE_W,
    h: (areaCfg.h / 100) * stageH,
  }

  const fields = config.fields || []
  const byId = new Map<string, PersonaliserField>()
  for (const f of fields) byId.set(f.id, f)

  const visibleFields = resolveVisibleFields(config, data)
  const fontStacks = buildFontStackMap(config)
  const layout = resolveStageLayout(config, data)
  const baseImg = options.transparentBackground
    ? ""
    : resolveStageBaseImage(config, data, options.variantOptions, options.baseImage)
  const safePrefix = (options.idPrefix || "podthumb").replace(/[^a-zA-Z0-9_-]/g, "") || "podthumb"

  const pickVal = (fieldId?: string): string | null => {
    if (!fieldId) return null
    const src = byId.get(fieldId)
    if (!src || (src.type !== "choice" && src.type !== "list")) return null
    const raw = Object.prototype.hasOwnProperty.call(data, fieldId) ? data[fieldId] : undefined
    const idx = resolveOptionIndex(src, raw)
    if (idx !== null && src.options[idx]) {
      return String(src.options[idx].value ?? src.options[idx].label)
    }
    return src.options[0] ? String(src.options[0].value ?? src.options[0].label) : null
  }

  const defs: string[] = []
  const layers: string[] = []

  for (const f of visibleFields) {
    const L = resolveEffectiveLayer(f, layout)
    if (!L) continue

    if (f.type === "text") {
      const raw = Object.prototype.hasOwnProperty.call(data, f.id) ? data[f.id] : undefined
      if (typeof raw !== "string" || !raw.trim()) continue
      const fontKey = pickVal(L.fontFrom) || L.font || "serif"
      const baseSize = ((L.size ?? 8) / 100) * A.h
      const minSize = resolveLayerMinFontSize(L, A.h, baseSize)
      const maxW = computeMaxAllowedTextWidth(L, A.w, A.x, STAGE_W, options.printArea)
      const measurer =
        options.fontMeasurers && typeof options.fontMeasurers[fontKey] === "function"
          ? options.fontMeasurers[fontKey]
          : null
      const fit = fitTextToWidth({
        text: raw,
        baseSize,
        minSize,
        maxWidth: maxW,
        trackingEm: L.tracking ?? 0,
        upper: Boolean(L.upper),
        maxLength: f.max,
        measurer,
      })
      options.onTextFit?.(f.id, fit)
      const content = fit.content
      if (!content) continue
      const fittedSize = fit.fittedSize
      const tx = ((L.x ?? 50) / 100) * A.w
      const ty = ((L.y ?? 50) / 100) * A.h
      const rawFill = pickVal(L.colorFrom) || L.color || "#222222"
      const fill = isSafeColor(rawFill) ? rawFill.trim() : "#222222"
      const align = L.align && SAFE_ALIGN.has(L.align) ? L.align : "middle"
      const fontFamily =
        (options.fontFamilyOverrides && options.fontFamilyOverrides[fontKey]) ||
        fontStacks[fontKey] ||
        FONT_STACKS.serif
      const attrs = [
        `x="${svgNum(tx, "text.x")}"`,
        `y="${svgNum(ty, "text.y")}"`,
        `text-anchor="${escXml(align)}"`,
        `dominant-baseline="central"`,
        `font-family="${escXml(fontFamily)}"`,
        `font-size="${svgNum(fittedSize, "text.fontSize")}"`,
        `font-weight="${escXml(L.weight ?? 400)}"`,
        L.tracking ? `letter-spacing="${svgNum(L.tracking, "text.tracking")}em"` : "",
        `fill="${escXml(fill)}"`,
        L.rotate
          ? `transform="rotate(${svgNum(L.rotate, "text.rotate")} ${svgNum(tx, "text.rx")} ${svgNum(ty, "text.ry")})"`
          : "",
      ]
        .filter(Boolean)
        .join(" ")
      layers.push(`<text ${attrs}>${escXml(content)}</text>`)
    } else if (f.type === "choice" || f.type === "list") {
      const raw = Object.prototype.hasOwnProperty.call(data, f.id) ? data[f.id] : undefined
      const idx = resolveOptionIndex(f, raw)
      const opt = idx !== null ? f.options[idx] : undefined
      if (opt?.image) {
        const href = options.choiceImageUrlResolver
          ? options.choiceImageUrlResolver(opt.image)
          : resolveAssetUrl(opt.image)
        if (href) {
          layers.push(
            `<image href="${escXml(href)}" x="${svgNum(((L.x ?? 0) / 100) * A.w, "img.x")}" y="${svgNum(((L.y ?? 0) / 100) * A.h, "img.y")}" width="${svgNum(((L.w ?? 100) / 100) * A.w, "img.w")}" height="${svgNum(((L.h ?? 100) / 100) * A.h, "img.h")}" preserveAspectRatio="xMidYMid meet" />`
          )
        }
      }
    } else if (f.type === "photo") {
      const raw = Object.prototype.hasOwnProperty.call(data, f.id) ? data[f.id] : undefined
      if (!raw || raw === "later" || typeof raw !== "object" || Array.isArray(raw)) continue
      const photo = raw as PhotoDataValue
      const resolvedHref = options.photoUrlResolver ? options.photoUrlResolver(photo.id) : ""
      const href = resolvedHref.startsWith("data:image/")
        ? resolvedHref
        : resolveAssetUrl(resolvedHref)
      if (!href) continue
      const box = {
        x: ((L.x ?? 0) / 100) * A.w,
        y: ((L.y ?? 0) / 100) * A.h,
        w: ((L.w ?? 100) / 100) * A.w,
        h: ((L.h ?? 100) / 100) * A.h,
      }
      const clipId = `${safePrefix}-clip-${escXml(f.id)}`
      defs.push(`<clipPath id="${clipId}">${shapeSvgMarkup(L.shape, box)}</clipPath>`)
      const rawZoom = typeof photo.zoom === "number" && Number.isFinite(photo.zoom) ? photo.zoom : 1
      const rawPx = typeof photo.x === "number" && Number.isFinite(photo.x) ? photo.x : 0
      const rawPy = typeof photo.y === "number" && Number.isFinite(photo.y) ? photo.y : 0
      const zoom = clamp(rawZoom, 1, 3)
      const px = clamp(rawPx, -1, 1)
      const py = clamp(rawPy, -1, 1)
      const w = box.w * zoom
      const h = box.h * zoom
      const ox = (w - box.w) / 2
      const oy = (h - box.h) / 2
      const ix = box.x - ox + px * ox
      const iy = box.y - oy + py * oy
      layers.push(
        `<g clip-path="url(#${clipId})"><image href="${escXml(href)}" x="${svgNum(ix, "photo.x")}" y="${svgNum(iy, "photo.y")}" width="${svgNum(w, "photo.w")}" height="${svgNum(h, "photo.h")}" preserveAspectRatio="xMidYMid slice" /></g>`
      )
    }
  }

  const labelAttr = options.title ? ` aria-label="${escXml(options.title)}"` : ""
  const crop = options.viewBox ?? (options.cropToPrintArea ? options.printArea : null)
  const vb = crop
    ? {
        x: (crop.x / 100) * STAGE_W,
        y: (crop.y / 100) * stageH,
        w: (crop.w / 100) * STAGE_W,
        h: (crop.h / 100) * stageH,
      }
    : { x: 0, y: 0, w: STAGE_W, h: stageH }
  const bgRect = options.transparentBackground
    ? ""
    : `<rect x="${svgNum(vb.x, "vb.x")}" y="${svgNum(vb.y, "vb.y")}" width="${svgNum(vb.w, "vb.w")}" height="${svgNum(vb.h, "vb.h")}" fill="${escXml(options.backgroundFill || "#f5f6f8")}" />`
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${svgNum(vb.x, "vb.x")} ${svgNum(vb.y, "vb.y")} ${svgNum(vb.w, "vb.w")} ${svgNum(vb.h, "vb.h")}" role="img"${labelAttr}>`,
    bgRect,
    baseImg
      ? `<image href="${escXml(baseImg)}" width="${svgNum(STAGE_W, "stageW")}" height="${svgNum(stageH, "stageH")}" preserveAspectRatio="xMidYMid slice" />`
      : "",
    defs.length ? `<defs>${defs.join("")}</defs>` : "",
    `<g transform="translate(${svgNum(A.x, "area.x")} ${svgNum(A.y, "area.y")})">${layers.join("")}</g>`,
    `</svg>`,
  ]
    .filter(Boolean)
    .join("")
}
