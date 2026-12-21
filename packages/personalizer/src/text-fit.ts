import * as opentypeNs from "opentype.js"
import type { Font as OpenTypeFont } from "opentype.js"
import type { GlyphWidthMeasurer, ParsedFontMetrics } from "./text-fit-core.js"

export {
  DEFAULT_MIN_FONT_SIZE_RATIO,
  DEFAULT_MIN_FONT_SIZE_STAGE,
  fallbackEstimateTextWidth,
  fitTextToWidth,
  resolveFontTtfUrl,
  resolveLayerMinFontSize,
  type FitTextParams,
  type FitTextResult,
  type GlyphWidthMeasurer,
  type ParsedFontMetrics,
} from "./text-fit-core.js"

const opentypeMod = opentypeNs as unknown as Record<string, unknown>
const parseOpenType = (
  typeof opentypeMod["parse"] === "function"
    ? opentypeMod["parse"]
    : (opentypeMod["default"] as Record<string, unknown>)["parse"]
) as typeof opentypeNs.parse

function toArrayBuffer(input: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (input instanceof ArrayBuffer) {
    return input
  }
  const copy = new Uint8Array(input.byteLength)
  copy.set(input)
  return copy.buffer
}

export function measureTextWidthWithFont(
  font: OpenTypeFont,
  text: string,
  fontSize: number,
  trackingEm = 0
): number {
  if (!text || !Number.isFinite(fontSize) || fontSize <= 0) return 0
  const upm = font.unitsPerEm || 1000
  const scale = fontSize / upm
  const chars = Array.from(text)
  let width = 0
  let prevGlyph: ReturnType<OpenTypeFont["charToGlyph"]> | null = null

  for (let i = 0; i < chars.length; i += 1) {
    const glyph = font.charToGlyph(chars[i])
    if (prevGlyph) {
      width += font.getKerningValue(prevGlyph, glyph) * scale
    }
    const adv =
      typeof glyph.advanceWidth === "number" && Number.isFinite(glyph.advanceWidth)
        ? glyph.advanceWidth
        : upm * 0.5
    width += adv * scale
    if (i < chars.length - 1 && trackingEm) {
      width += trackingEm * fontSize
    }
    prevGlyph = glyph
  }

  return width
}

export function parseFontMetrics(
  binary: ArrayBuffer | Uint8Array,
  fallbackFamily = ""
): ParsedFontMetrics {
  const font = parseOpenType(toArrayBuffer(binary))
  const familyName =
    (font.names?.fontFamily &&
      (font.names.fontFamily.en || Object.values(font.names.fontFamily)[0])) ||
    fallbackFamily
  return {
    family: String(familyName || fallbackFamily),
    unitsPerEm: font.unitsPerEm || 1000,
    font,
    measureTextWidth(text: string, fontSize: number, trackingEm = 0): number {
      return measureTextWidthWithFont(font, text, fontSize, trackingEm)
    },
  }
}
