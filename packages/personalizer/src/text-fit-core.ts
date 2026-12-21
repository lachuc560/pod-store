import type { LayerConfig } from "./types.js"

/**
 * Measures the horizontal advance width (in the same coordinate units as `fontSize`)
 * of `text` rendered at `fontSize` with optional letter spacing `trackingEm` (in em units).
 */
export type GlyphWidthMeasurer = (
  text: string,
  fontSize: number,
  trackingEm?: number
) => number

export interface ParsedFontMetrics {
  readonly family: string
  readonly unitsPerEm: number
  readonly font: unknown
  measureTextWidth: GlyphWidthMeasurer
}

export interface FitTextParams {
  text: string
  baseSize: number
  minSize: number
  maxWidth: number
  trackingEm?: number
  upper?: boolean
  maxLength?: number
  measurer?: GlyphWidthMeasurer | null
}

export interface FitTextResult {
  content: string
  fittedSize: number
  baseSize: number
  minSize: number
  maxWidth: number
  measuredWidth: number
  fits: boolean
  overflowed: boolean
  hitMaxLength: boolean
  needsManualReview: boolean
  usedRealGlyphMetrics: boolean
}

export const DEFAULT_MIN_FONT_SIZE_RATIO = 0.22
export const DEFAULT_MIN_FONT_SIZE_STAGE = 14

/**
 * Maps a template font URL such as `/fonts/great-vibes.woff2` to its sibling `.ttf` URL
 * so `opentype.js` can parse real glyph metrics identically in both browser and server.
 */
export function resolveFontTtfUrl(fontUrl: string): string {
  const trimmed = fontUrl.trim()
  if (/\.woff2$/i.test(trimmed)) {
    return trimmed.replace(/\.woff2$/i, ".ttf")
  }
  return trimmed
}

/**
 * Resolves the minimum allowed font size (in SVG stage coordinates) for a text layer.
 */
export function resolveLayerMinFontSize(
  layer: LayerConfig,
  areaH: number,
  baseSize: number
): number {
  if (typeof layer.minSize === "number" && Number.isFinite(layer.minSize) && layer.minSize > 0) {
    return Math.min(baseSize, (layer.minSize / 100) * areaH)
  }
  return Math.min(baseSize, Math.max(DEFAULT_MIN_FONT_SIZE_STAGE, baseSize * DEFAULT_MIN_FONT_SIZE_RATIO))
}

/**
 * Fallback approximate measurer used ONLY when no real font binary has been loaded yet.
 */
export function fallbackEstimateTextWidth(
  text: string,
  fontSize: number,
  trackingEm = 0,
  upper = false
): number {
  if (!text || fontSize <= 0) return 0
  const charCount = Array.from(text).length
  const estCharW = fontSize * (upper ? 0.66 : 0.56) * (1 + trackingEm)
  return Math.max(1, charCount) * estCharW
}

/**
 * Canonical text-fitting function shared by both the browser preview and the server
 * print-file builder.
 */
export function fitTextToWidth(params: FitTextParams): FitTextResult {
  const rawTrimmed = params.text.trim()
  const content = params.upper ? rawTrimmed.toUpperCase() : rawTrimmed
  const baseSize = Math.max(1, params.baseSize)
  const minSize = Math.max(1, Math.min(baseSize, params.minSize))
  const maxWidth = Math.max(1, params.maxWidth)
  const trackingEm =
    typeof params.trackingEm === "number" && Number.isFinite(params.trackingEm)
      ? params.trackingEm
      : 0
  const hitMaxLength =
    typeof params.maxLength === "number" &&
    Number.isFinite(params.maxLength) &&
    params.maxLength > 0 &&
    Array.from(rawTrimmed).length >= params.maxLength

  const usedRealGlyphMetrics = typeof params.measurer === "function"
  const measure: GlyphWidthMeasurer = usedRealGlyphMetrics
    ? (params.measurer as GlyphWidthMeasurer)
    : (t, sz, tr) => fallbackEstimateTextWidth(t, sz, tr, Boolean(params.upper))

  if (!content) {
    return {
      content: "",
      fittedSize: baseSize,
      baseSize,
      minSize,
      maxWidth,
      measuredWidth: 0,
      fits: true,
      overflowed: false,
      hitMaxLength: false,
      needsManualReview: false,
      usedRealGlyphMetrics,
    }
  }

  let fittedSize = baseSize
  let measuredWidth = measure(content, fittedSize, trackingEm)

  if (measuredWidth > maxWidth && measuredWidth > 0) {
    const scaled = baseSize * (maxWidth / measuredWidth)
    if (scaled < minSize) {
      fittedSize = minSize
      measuredWidth = measure(content, fittedSize, trackingEm)
      return {
        content,
        fittedSize,
        baseSize,
        minSize,
        maxWidth,
        measuredWidth,
        fits: false,
        overflowed: true,
        hitMaxLength,
        needsManualReview: true,
        usedRealGlyphMetrics,
      }
    }
    fittedSize = scaled
    measuredWidth = measure(content, fittedSize, trackingEm)
    if (measuredWidth > maxWidth && fittedSize > minSize) {
      const refined = Math.max(minSize, fittedSize * (maxWidth / measuredWidth))
      fittedSize = refined
      measuredWidth = measure(content, fittedSize, trackingEm)
    }
  }

  const overflowed = measuredWidth > maxWidth + 0.5
  return {
    content,
    fittedSize,
    baseSize,
    minSize,
    maxWidth,
    measuredWidth,
    fits: !overflowed,
    overflowed,
    hitMaxLength,
    needsManualReview: overflowed || hitMaxLength,
    usedRealGlyphMetrics,
  }
}
