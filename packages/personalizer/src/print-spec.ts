import { resolveStageLayout } from "./logic.js"
import { STAGE_W } from "./preview.js"
import type {
  PersonaliserConfig,
  PersonaliserData,
  PrintArea,
  PrintBox,
} from "./types.js"

/**
 * Everything needed to turn the on-screen preview into a file for one physical size:
 * the rectangle of the stage that is printed, and the paper size it fills.
 */
export interface ResolvedPrintSpec {
  /** Printed rectangle in percent of the stage. May run past 0..100 (a mug wrap does). */
  box: PrintBox
  width_in: number
  height_in: number
  dpi: number
  widthPx: number
  heightPx: number
}

const DEFAULT_DPI = 300

function positive(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback
}

function stageHeight(config: PersonaliserConfig): number {
  return STAGE_W / positive(config.stage?.ratio, 1)
}

/** Reads the value of the Size option from a variant key such as "Color=Navy|Size=8 x 10 in". */
export function sizeFromVariantKey(variantKey: string | null | undefined): string | null {
  if (typeof variantKey !== "string") return null
  for (const part of variantKey.split("|")) {
    const at = part.search(/[:=]/)
    if (at > 0 && part.slice(0, at).trim().toLowerCase() === "size") {
      return part.slice(at + 1).trim() || null
    }
  }
  return null
}

/**
 * Resolves the printed rectangle and the physical size for a design on one variant size.
 *
 * `stage.print_box` is the product face measured on the design's own photo. Without it the
 * template's `print_area` rectangle is used. The printed rectangle is the smallest one with the
 * paper's proportions that holds the whole face, on the same center: no size stretches the
 * design or cuts into it, and a longer size simply shows more background.
 */
export function resolvePrintSpec(
  config: PersonaliserConfig,
  printArea: PrintArea,
  size?: string | null
): ResolvedPrintSpec {
  const stageH = stageHeight(config)
  // Early orders froze a print_area with the paper size only: their face is the whole stage.
  const areaIsComplete = [printArea.x, printArea.y, printArea.w, printArea.h].every(Number.isFinite)
  const face: PrintBox =
    config.stage?.print_box ??
    (areaIsComplete
      ? { x: printArea.x, y: printArea.y, w: printArea.w, h: printArea.h }
      : { x: 0, y: 0, w: 100, h: 100 })
  const faceW = (face.w / 100) * STAGE_W
  const faceH = (face.h / 100) * stageH

  const bySize =
    size && printArea.sizes && Object.prototype.hasOwnProperty.call(printArea.sizes, size)
      ? printArea.sizes[size]
      : null
  let widthIn = positive(bySize?.width_in ?? printArea.width_in, 3)
  let heightIn = positive(bySize?.height_in ?? printArea.height_in, widthIn)
  const dpi = positive(bySize?.dpi ?? printArea.dpi, DEFAULT_DPI)

  if (printArea.shape === "long-side") {
    // Sold by its longest side ("12 in"): the other side follows the shape of the product.
    const longSide = Math.max(widthIn, heightIn)
    const scale = longSide / Math.max(faceW, faceH)
    widthIn = Math.round(faceW * scale * 100) / 100
    heightIn = Math.round(faceH * scale * 100) / 100
  }

  const widthPx = Math.max(1, Math.round(widthIn * dpi))
  const heightPx = Math.max(1, Math.round(heightIn * dpi))
  const paper = widthPx / heightPx
  const boxW = Math.max(faceW, faceH * paper)
  const boxH = boxW / paper
  const centerX = ((face.x + face.w / 2) / 100) * STAGE_W
  const centerY = ((face.y + face.h / 2) / 100) * stageH

  return {
    box: {
      x: ((centerX - boxW / 2) / STAGE_W) * 100,
      y: ((centerY - boxH / 2) / stageH) * 100,
      w: (boxW / STAGE_W) * 100,
      h: (boxH / stageH) * 100,
    },
    width_in: widthIn,
    height_in: heightIn,
    dpi,
    widthPx,
    heightPx,
  }
}

/**
 * The rectangle one artwork file must cover so that every size can be cut from it, and the
 * pixels it needs for the sharpest size.
 */
export function resolvePrintArtSpec(
  config: PersonaliserConfig,
  printArea: PrintArea
): { box: PrintBox; widthPx: number; heightPx: number } {
  const specs = printSizesOf(printArea).map((size) => resolvePrintSpec(config, printArea, size))
  const x = Math.min(...specs.map((s) => s.box.x))
  const y = Math.min(...specs.map((s) => s.box.y))
  const w = Math.max(...specs.map((s) => s.box.x + s.box.w)) - x
  const h = Math.max(...specs.map((s) => s.box.y + s.box.h)) - y
  return {
    box: { x, y, w, h },
    widthPx: Math.round(Math.max(...specs.map((s) => (s.widthPx * w) / s.box.w))),
    heightPx: Math.round(Math.max(...specs.map((s) => (s.heightPx * h) / s.box.h))),
  }
}

/** Every size a template is sold in, or one unnamed entry when the template has a single size. */
export function printSizesOf(printArea: PrintArea): Array<string | null> {
  const names = Object.keys(printArea.sizes ?? {})
  return names.length > 0 ? names : [null]
}

/**
 * Keys of `print_art` a design needs for one template. A design whose picture changes with an
 * answer (three flowers, four hearts) needs one file per answer: "mug@3", "mug@4".
 */
export function printArtKeysFor(config: PersonaliserConfig, templateHandle: string): string[] {
  const by = config.stage?.layouts?.by
  const keys = by ? Object.keys(by) : []
  return keys.length > 0 ? keys.map((key) => `${templateHandle}@${key}`) : [templateHandle]
}

/** Finds the print file for the customer's answers, or null when that file was never supplied. */
export function resolvePrintArtPath(
  config: PersonaliserConfig,
  data: PersonaliserData,
  printArt: Record<string, string> | null | undefined,
  templateHandle: string
): string | null {
  if (!printArt) return null
  const by = config.stage?.layouts?.by
  let key = templateHandle
  if (by && Object.keys(by).length > 0) {
    const active = resolveStageLayout(config, data)
    const found = Object.entries(by).find(([, entry]) => entry === active)
    if (!found) return null
    key = `${templateHandle}@${found[0]}`
  }
  const path = Object.prototype.hasOwnProperty.call(printArt, key) ? printArt[key] : null
  return typeof path === "string" && path.trim() ? path : null
}
