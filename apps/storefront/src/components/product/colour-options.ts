/**
 * Colour option helpers for the product page: which axis is the colour axis, the swatch fill
 * for a garment colour name, and the caption under the picture when the picture may not show
 * the colour the shopper picked.
 */

/**
 * Garment colour names to swatch fills. This is product data (the colour of the blank), not a
 * UI colour, and mirrors NAMED_SWATCH_HEX in apps/backend/src/lib/product-badges.ts that feeds the
 * listing card swatches, so the page and the cards show the same dot for the same colour.
 */
const GARMENT_SWATCH_FILL: Record<string, string> = {
  black: "#1f2328",
  white: "#ffffff",
  "heather grey": "#b5b9c0",
  "heather gray": "#b5b9c0",
  grey: "#9ba1a8",
  gray: "#9ba1a8",
  charcoal: "#3b4048",
  navy: "#1e3150",
  "forest green": "#234d3a",
  forest: "#234d3a",
  green: "#2d6a4f",
  olive: "#5f6b47",
  sand: "#d6c8b2",
  cream: "#f3ede0",
  natural: "#e7decb",
  ash: "#d8dce0",
  red: "#b81d24",
  berry: "#8c2f39",
  maroon: "#6b1d2f",
  pink: "#e5a4b4",
  blue: "#2b5b84",
  "royal blue": "#254e9b",
  "light blue": "#9ec5e8",
  yellow: "#e8c547",
  gold: "#c9a64b",
  silver: "#c8cdd2",
  purple: "#5b3e7a",
  orange: "#d96b27",
  brown: "#6e4b3a",
}

export function isColourAxisName(name: string): boolean {
  const n = name.trim().toLowerCase()
  return n === "colour" || n === "color"
}

export function swatchFillFor(value: string): string | null {
  return GARMENT_SWATCH_FILL[value.trim().toLowerCase()] ?? null
}

/** Swatches are used only when every value has a known fill; otherwise text buttons stay. */
export function swatchFillsFor(values: readonly string[]): Map<string, string> | null {
  if (values.length === 0) return null
  const out = new Map<string, string>()
  for (const v of values) {
    const fill = swatchFillFor(v)
    if (!fill) return null
    out.set(v, fill)
  }
  return out
}

function sameColour(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase()
}

/**
 * The colour of the picture on screen, when our data says so. Uses the personaliser stage
 * variant map (`stage.variants`), whose keys are an option value ("black") or a full variant key
 * ("colour=black|size=m"). Returns null when the picture's colour is not recorded.
 */
export function imageColourFromStageVariants(input: {
  colourAxisName: string
  colourValues: readonly string[]
  selectedColour: string
  displayedImage: string | null
  stageVariants: Record<string, string> | null | undefined
}): string | null {
  const map = input.stageVariants
  if (!map || typeof map !== "object") return null
  const axis = input.colourAxisName.trim().toLowerCase()

  const colourOfKey = (key: string): string | null => {
    const k = key.trim().toLowerCase()
    for (const part of k.split("|")) {
      const [name, value] = part.includes("=") ? part.split("=", 2) : [null, part]
      if (name !== null && name.trim() !== axis) continue
      const match = input.colourValues.find((c) => sameColour(c, value ?? ""))
      if (match) return match
    }
    return null
  }

  // A picture recorded for the selected colour is what the stage shows for it.
  for (const key of Object.keys(map)) {
    const c = colourOfKey(key)
    if (c && sameColour(c, input.selectedColour)) return c
  }

  if (!input.displayedImage) return null
  const shown = input.displayedImage.split("?")[0]
  for (const [key, img] of Object.entries(map)) {
    if (typeof img !== "string" || img.split("?")[0] !== shown) continue
    const c = colourOfKey(key)
    if (c) return c
  }
  return null
}

/**
 * Caption under the picture. Null when the picture shows the selected colour (or there is no
 * colour choice); "Shown in <colour>" when we know the picture is another colour; otherwise a
 * plain warning that the preview colour may differ.
 */
export function previewColourCaption(input: {
  colourValues: readonly string[]
  selectedColour: string | null | undefined
  imageColour: string | null
}): string | null {
  if (input.colourValues.length < 2 || !input.selectedColour) return null
  if (input.imageColour === null) return "Preview color may differ from your selection"
  if (sameColour(input.imageColour, input.selectedColour)) return null
  return `Shown in ${input.imageColour}`
}
