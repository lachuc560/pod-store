import type { MedusaContainer } from "@medusajs/framework/types"
import {
  buildPreviewSvgString,
  type PersonaliserConfig,
  type PersonaliserData,
} from "@pod-store/personalizer"
import { Resvg } from "@resvg/resvg-js"
import { existsSync, readFileSync } from "node:fs"
import { extname, resolve, sep } from "node:path"
import sharp from "sharp"
import { loadTemplateFontBundle } from "../../modules/fulfil/print-builder"
import { POD_MODULE } from "../../modules/pod"
import type PodModuleService from "../../modules/pod/service"
import { resolveRepoDataDir } from "../catalog-data"

export interface InlineEmailImage {
  cid: string
  content_type: string
  content_base64: string
}

const PREVIEW_PX = 192
/** Keeps a message with many lines well under mailbox size limits. */
const MAX_PREVIEWS_PER_EMAIL = 12

function localImageDataUri(src: string, dataDir: string): string {
  const clean = src.trim().replace(/^\/+/, "").split("?")[0]
  const imgRoot = resolve(dataDir, "img")
  const abs = resolve(dataDir, clean)
  if (!abs.startsWith(imgRoot + sep) || !existsSync(abs)) return ""
  const ext = extname(abs).toLowerCase()
  const mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg"
  return `data:${mime};base64,${readFileSync(abs).toString("base64")}`
}

/**
 * Renders the shopper's own preview as a small JPEG carried inside the message. Gmail and
 * Outlook strip inline SVG, and the stock product photo shows a sample name, not theirs.
 * Uploaded photos are private and are left out. Returns null when the preview cannot be
 * drawn from local files; the caller then falls back to the product picture.
 */
export async function renderPreviewImage(input: {
  cid: string
  config: PersonaliserConfig
  answers: PersonaliserData
  baseImage?: string | null
  dataDir?: string
}): Promise<InlineEmailImage | null> {
  const dataDir = input.dataDir ?? resolveRepoDataDir()
  try {
    const fonts = loadTemplateFontBundle(input.config, dataDir)
    const svg = buildPreviewSvgString(input.config, input.answers, {
      baseImage: input.baseImage || undefined,
      fontMeasurers: fonts.measurers,
      fontFamilyOverrides: fonts.fontFamilyOverrides,
      photoUrlResolver: () => "",
      idPrefix: "mail",
    })
    let missing = false
    const inlined = svg.replace(/<image href="([^"]+)"/g, (_m, href: string) => {
      const uri = localImageDataUri(href, dataDir)
      if (!uri) missing = true
      return `<image href="${uri}"`
    })
    if (missing) return null
    const png = new Resvg(inlined, {
      fitTo: { mode: "width", value: PREVIEW_PX * 2 },
      font: { fontFiles: fonts.fontFiles, loadSystemFonts: false },
    })
      .render()
      .asPng()
    const jpeg = await sharp(Buffer.from(png))
      .resize(PREVIEW_PX, PREVIEW_PX, { fit: "cover" })
      .flatten({ background: "#f5f6f8" })
      .jpeg({ quality: 82 })
      .toBuffer()
    return { cid: input.cid, content_type: "image/jpeg", content_base64: jpeg.toString("base64") }
  } catch {
    return null
  }
}

/** Preview images for the personalised lines of an order or cart, keyed by line id. */
export async function renderLinePreviewImages(
  container: Pick<MedusaContainer, "resolve">,
  lines: ReadonlyArray<{
    id: string
    thumbnail?: string | null
    metadata?: Record<string, unknown> | null
  }>
): Promise<Map<string, InlineEmailImage>> {
  const out = new Map<string, InlineEmailImage>()
  const withSnapshot = lines
    .filter((l) => typeof l.metadata?._snapshot === "string")
    .slice(0, MAX_PREVIEWS_PER_EMAIL)
  if (withSnapshot.length === 0) return out
  let podService: PodModuleService
  try {
    podService = container.resolve(POD_MODULE) as PodModuleService
  } catch {
    return out
  }
  const snapshots = await podService.listPersonalisationSnapshots({
    id: withSnapshot.map((l) => String(l.metadata?._snapshot)),
  })
  const byId = new Map(snapshots.map((s) => [s.id, s]))
  for (const [index, line] of withSnapshot.entries()) {
    const snap = byId.get(String(line.metadata?._snapshot))
    if (!snap) continue
    const image = await renderPreviewImage({
      cid: `preview-${index + 1}@pod-store`,
      config: snap.resolved_config as unknown as PersonaliserConfig,
      answers: snap.canonical_answers as unknown as PersonaliserData,
      baseImage: line.thumbnail ?? null,
    })
    if (image) out.set(line.id, image)
  }
  return out
}
