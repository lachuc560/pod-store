import type { IFileModuleService, MedusaContainer } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import {
  buildPreviewSvgString,
  parseFontMetrics,
  resolveFontTtfUrl,
  resolvePrintArtPath,
  resolvePrintArtSpec,
  resolvePrintSpec,
  sizeFromVariantKey,
  type FitTextResult,
  type GlyphWidthMeasurer,
  type ParsedFontMetrics,
  type PersonaliserConfig,
  type PersonaliserData,
  type PhotoDataValue,
  type PrintArea,
} from "@pod-store/personalizer"
import { Resvg } from "@resvg/resvg-js"
import { createHash } from "node:crypto"
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs"
import { basename, extname, join, relative, resolve } from "node:path"
import sharp from "sharp"
import { POD_MODULE } from "../pod"
import type PodModuleService from "../pod/service"
import { findBlockedTerms, loadBlockedTerms, loadReviewTerms } from "../../lib/admin-catalog"
import { resolvePrivatePrintDir } from "./adapters/dry-run"
import {
  buildSignedPrintAssetUrl,
  buildSignedSupplierPhotoUrl,
  isValidAssetKey,
  resolveContainedPrivateAssetPath,
} from "./signed-assets"

export const MAX_CONCURRENT_PRINT_RENDERS = 2
export const DEFAULT_PRINT_RENDER_TIMEOUT_MS = 30_000
export const DEFAULT_MAX_PRINT_PIXELS = 100_000_000 // 100 MP safe upper cap

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export class PrintArtMissingError extends Error {
  readonly code = "print_art_missing"
  constructor(message: string) {
    super(message)
    this.name = "PrintArtMissingError"
  }
}

export class PrintPixelCapError extends Error {
  readonly code = "print_pixel_cap_exceeded"
  constructor(message: string) {
    super(message)
    this.name = "PrintPixelCapError"
  }
}

export class PrintRenderTimeoutError extends Error {
  readonly code = "print_render_timeout"
  constructor(message: string) {
    super(message)
    this.name = "PrintRenderTimeoutError"
  }
}

export class PrintStorageVerificationError extends Error {
  readonly code = "print_storage_verification_failed"
  constructor(message: string) {
    super(message)
    this.name = "PrintStorageVerificationError"
  }
}

export class PrintUploadOwnershipError extends Error {
  readonly code = "print_upload_ownership_invalid"
  constructor(message: string) {
    super(message)
    this.name = "PrintUploadOwnershipError"
  }
}

export interface SnapshotPrintSource {
  id: string
  template_handle: string
  template_version: number
  resolved_config: Record<string, unknown>
  canonical_answers: Record<string, unknown>
  low_resolution?: boolean
  font_hashes?: Record<string, string> | null
}

export interface PrintAreaWithCap extends PrintArea {
  max_pixels?: number
  max_width_px?: number
  max_height_px?: number
}

export interface BuildPrintFileOptions {
  orderId: string
  orderNumber?: string
  lineItemId: string
  generation?: number
  requestId?: string
  snapshot: SnapshotPrintSource
  /**
   * Variant key of the ordered line ("Size=8 x 10 in"). Its size decides the paper size.
   */
  variantKey?: string | null
  /**
   * Print mode from the design (`"art-and-text"` default or `"text-only"`).
   */
  printMode?: "art-and-text" | "text-only"
  /**
   * Relative path under `data/print/` (e.g. `"print/demo-pine-ridge-art.png"`).
   * Required whenever `printMode === "art-and-text"`.
   */
  printArtPath?: string | null
  /**
   * Optional explicit print area override used only if the snapshot did not capture `print_area`.
   */
  fallbackPrintArea?: PrintAreaWithCap | null
  dataDir?: string
  devPrintDir?: string
  /**
   * Optional cap on rendered pixel side for tests (0 or omitted = full template print resolution).
   */
  maxPixelSide?: number
  /**
   * Override render timeout in ms (defaults to 30,000 ms).
   */
  timeoutMs?: number
  /**
   * Optional hook for tests to simulate slow render work inside the concurrency semaphore.
   */
  renderDelayMs?: number
  /**
   * Optional photo binary loader (defaults to loading from Medusa private upload store).
   */
  loadPhotoBinary?: (
    uploadId: string
  ) => Promise<{ buffer: Buffer; contentType: string; width?: number; height?: number } | null>
  /**
   * When true, skips saving into Medusa File module (used by standalone unit tests).
   */
  skipPrivateFileStore?: boolean
  /**
   * Force Medusa File module store even outside NODE_ENV=production (used by unit tests verifying R12).
   */
  forceFileModuleStore?: boolean
  baseUrl?: string
  env?: Record<string, string | undefined>
  nowMs?: number
}

export interface BuiltPrintFileResult {
  storageKey: string
  devPath: string
  widthPx: number
  heightPx: number
  transparent: boolean
  compositedPrintArt: boolean
  printSpecHash: string
  fontHashes: Record<string, string>
  svg: string
  pngBuffer: Buffer
  signedUrl: string
  signedExpiresAt: string
  photoSignedUrls: Record<string, string>
  manualReview: boolean
  manualReviewReasons: string[]
  textFits: Record<string, FitTextResult>
}

const fontMetricsCache = new Map<string, ParsedFontMetrics>()

// Item 26 (R43): Bounded print render semaphore (max 2 concurrent renders)
let activePrintRenders = 0
let peakPrintRenders = 0
const renderWaitQueue: Array<() => void> = []

/**
 * Normalises an S3 key prefix: trims whitespace and slashes around each segment and joins
 * the non-empty segments with "/", ending with "/" ("", "prints/", "shop/prints/").
 * "/prints//a/" and "prints/a" both become "prints/a/".
 */
export function normaliseS3Prefix(raw: string | undefined | null): string {
  if (typeof raw !== "string") return ""
  const segments = raw
    .split("/")
    .map((seg) => seg.trim())
    .filter(Boolean)
  return segments.length > 0 ? `${segments.join("/")}/` : ""
}

const SAFE_KEY_SEGMENT_RE = /^[A-Za-z0-9._-]+$/

/**
 * Splits a file-module key returned for a private print into its prefix path and file name.
 * The prefix (from S3_PREFIX, raw or normalised) may contain "/" segments; each segment and
 * the file name must match the asset allow-list, and ".." is refused everywhere.
 */
export function parsePrintStorageKey(
  key: string,
  rawPrefix: string | undefined | null
): { ok: true; prefix: string; leaf: string } | { ok: false; error: string } {
  if (typeof key !== "string" || !key) return { ok: false, error: "empty key" }
  const prefixes = [...new Set([normaliseS3Prefix(rawPrefix), typeof rawPrefix === "string" ? rawPrefix : ""])]
    .filter((p) => p && key.startsWith(p))
    .sort((a, b) => b.length - a.length)
  const prefix = prefixes[0] ?? ""
  const leaf = key.slice(prefix.length)
  if (!isValidAssetKey(leaf)) return { ok: false, error: `invalid file name "${leaf}"` }
  const segments = normaliseS3Prefix(prefix).split("/").filter(Boolean)
  for (const seg of segments) {
    if (!SAFE_KEY_SEGMENT_RE.test(seg) || seg === "." || seg.includes("..")) {
      return { ok: false, error: `invalid prefix segment "${seg}"` }
    }
  }
  return { ok: true, prefix, leaf }
}

/** A 60 x 80 in blanket needs about 1.5 GB while it renders, so files this big go one at a time. */
export const LARGE_PRINT_PIXELS = 30_000_000
let largeRenderQueue: Promise<unknown> = Promise.resolve()

export function runLargeRenderAlone<T>(pixels: number, fn: () => Promise<T>): Promise<T> {
  if (pixels <= LARGE_PRINT_PIXELS) return fn()
  const run = largeRenderQueue.then(fn, fn)
  largeRenderQueue = run.catch(() => undefined)
  return run
}

export function getActivePrintRenderCount(): number {
  return activePrintRenders
}

export function getPeakPrintRenderCount(): number {
  return peakPrintRenders
}

export function resetPeakPrintRenderCount(): void {
  peakPrintRenders = activePrintRenders
}

async function acquirePrintRenderSlot(): Promise<void> {
  if (activePrintRenders < MAX_CONCURRENT_PRINT_RENDERS) {
    activePrintRenders += 1
    if (activePrintRenders > peakPrintRenders) peakPrintRenders = activePrintRenders
    return
  }
  await new Promise<void>((resolveWait) => {
    renderWaitQueue.push(resolveWait)
  })
  activePrintRenders += 1
  if (activePrintRenders > peakPrintRenders) peakPrintRenders = activePrintRenders
}

function releasePrintRenderSlot(): void {
  activePrintRenders = Math.max(0, activePrintRenders - 1)
  const next = renderWaitQueue.shift()
  if (next) next()
}

async function withPrintRenderSlotAndTimeout<T>(
  timeoutMs: number,
  fn: () => Promise<T>
): Promise<T> {
  await acquirePrintRenderSlot()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const work = fn()
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new PrintRenderTimeoutError(`Print render exceeded ${timeoutMs}ms timeout.`))
      }, timeoutMs)
    })
    return await Promise.race([work, timeout])
  } finally {
    if (timer) clearTimeout(timer)
    releasePrintRenderSlot()
  }
}

export function resolveRepoDataDir(customDir?: string): string {
  if (customDir && customDir.trim()) return resolve(customDir.trim())
  const cwd = process.cwd()
  if (cwd.replace(/\\/g, "/").endsWith("apps/backend")) return resolve(cwd, "../../data")
  return resolve(cwd, "data")
}

export function safeSlug(input: string): string {
  return (
    String(input || "")
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "item"
  )
}

function mimeFromExt(filePath: string): string {
  const ext = extname(filePath).toLowerCase()
  if (ext === ".png") return "image/png"
  if (ext === ".webp") return "image/webp"
  if (ext === ".svg") return "image/svg+xml"
  return "image/jpeg"
}

export function loadTemplateFontBundle(
  config: PersonaliserConfig,
  dataDir: string
): {
  measurers: Record<string, GlyphWidthMeasurer>
  fontFiles: string[]
  fontFamilyOverrides: Record<string, string>
  fontHashes: Record<string, string>
} {
  const fontsDir = resolve(dataDir, "fonts")
  const measurers: Record<string, GlyphWidthMeasurer> = Object.create(null)
  const fontFamilyOverrides: Record<string, string> = Object.create(null)
  const fontFileSet = new Set<string>()
  const fontHashes: Record<string, string> = Object.create(null)

  const registerFont = (key: string, family: string, abs: string) => {
    const bytes = readFileSync(abs)
    let parsed = fontMetricsCache.get(abs)
    if (!parsed) {
      parsed = parseFontMetrics(bytes, family)
      fontMetricsCache.set(abs, parsed)
    }
    measurers[key] = parsed.measureTextWidth
    fontFamilyOverrides[key] = family
    fontFileSet.add(abs)
    fontHashes[basename(abs)] = createHash("sha256").update(bytes).digest("hex")
  }

  const entries = Array.isArray(config.fonts) ? config.fonts : []
  const defaultMap: Record<string, { family: string; file: string }> = {
    script: { family: "Great Vibes", file: "great-vibes.ttf" },
    serif: { family: "Playfair Display", file: "playfair-display.ttf" },
    hand: { family: "Caveat", file: "caveat.ttf" },
    sans: { family: "DM Sans", file: "dm-sans.ttf" },
  }

  for (const [key, def] of Object.entries(defaultMap)) {
    const abs = join(fontsDir, def.file)
    if (existsSync(abs)) {
      registerFont(key, def.family, abs)
    }
  }

  for (const f of entries) {
    if (!f.key || !f.url) continue
    const ttfUrl = resolveFontTtfUrl(f.url)
    const rel = ttfUrl.replace(/^\/+/, "")
    const abs = resolve(dataDir, rel)
    if (!abs.startsWith(fontsDir) || !existsSync(abs)) continue
    registerFont(f.key, f.family, abs)
  }

  return {
    measurers,
    fontFiles: [...fontFileSet],
    fontFamilyOverrides,
    fontHashes,
  }
}

/**
 * R39 (small part): computes deterministic SHA-256 hashes of every repo font file
 * referenced by a template config so the personalisation snapshot pins exact font binaries.
 */
export function computeTemplateFontHashes(
  config: PersonaliserConfig,
  dataDir?: string
): Record<string, string> {
  const dir = resolveRepoDataDir(dataDir)
  return loadTemplateFontBundle(config, dir).fontHashes
}

export function extractPrintAreaFromSnapshot(
  snapshot: SnapshotPrintSource,
  fallback?: PrintAreaWithCap | null
): PrintAreaWithCap {
  const cfg = snapshot.resolved_config as Record<string, unknown>
  const embedded = (cfg.print_area || cfg.printArea) as PrintAreaWithCap | undefined
  if (embedded && typeof embedded === "object") {
    return embedded
  }
  if (fallback && typeof fallback === "object") {
    return fallback
  }
  return {
    x: 0,
    y: 0,
    w: 100,
    h: 100,
    width_in: 3,
    height_in: 3,
    dpi: 300,
    transparent: true,
  }
}

export function computePrintDimensionsPx(
  printArea: PrintAreaWithCap,
  stageRatio = 1,
  maxPixelSide?: number
): { widthPx: number; heightPx: number; fullWidthPx: number; fullHeightPx: number } {
  const dpi = typeof printArea.dpi === "number" && printArea.dpi > 0 ? printArea.dpi : 300
  const fullWidthPx =
    typeof printArea.width_in === "number" && printArea.width_in > 0
      ? Math.round(printArea.width_in * dpi)
      : 900
  const fullHeightPx =
    typeof printArea.height_in === "number" && printArea.height_in > 0
      ? Math.round(printArea.height_in * dpi)
      : Math.round(fullWidthPx / (stageRatio || 1))

  let widthPx = fullWidthPx
  let heightPx = fullHeightPx

  if (maxPixelSide && maxPixelSide > 0 && Math.max(widthPx, heightPx) > maxPixelSide) {
    const scale = maxPixelSide / Math.max(widthPx, heightPx)
    widthPx = Math.max(1, Math.round(widthPx * scale))
    heightPx = Math.max(1, Math.round(heightPx * scale))
  }

  return { widthPx, heightPx, fullWidthPx, fullHeightPx }
}

export function assertPrintPixelCap(
  printArea: PrintAreaWithCap,
  widthPx: number,
  heightPx: number
): void {
  const maxPixels =
    typeof printArea.max_pixels === "number" && printArea.max_pixels > 0
      ? printArea.max_pixels
      : DEFAULT_MAX_PRINT_PIXELS
  if (
    typeof printArea.max_width_px === "number" &&
    printArea.max_width_px > 0 &&
    widthPx > printArea.max_width_px
  ) {
    throw new PrintPixelCapError(
      `Print width ${widthPx}px exceeds template max_width_px ${printArea.max_width_px}px.`
    )
  }
  if (
    typeof printArea.max_height_px === "number" &&
    printArea.max_height_px > 0 &&
    heightPx > printArea.max_height_px
  ) {
    throw new PrintPixelCapError(
      `Print height ${heightPx}px exceeds template max_height_px ${printArea.max_height_px}px.`
    )
  }
  if (widthPx * heightPx > maxPixels) {
    throw new PrintPixelCapError(
      `Print resolution ${widthPx}x${heightPx} (${widthPx * heightPx} px) exceeds cap (${maxPixels} px).`
    )
  }
}

/**
 * Computes a deterministic fingerprint of the print specification (supplier + dimensions +
 * transparency + print_mode + print_art) so re-routing detects spec incompatibilities (Item 13 / R40).
 */
export function computePrintSpecHash(params: {
  supplierCode: string
  templateHandle: string
  widthPx: number
  heightPx: number
  transparent: boolean
  printMode: string
  printArtPath: string | null
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        supplierCode: params.supplierCode,
        templateHandle: params.templateHandle,
        widthPx: params.widthPx,
        heightPx: params.heightPx,
        transparent: params.transparent,
        printMode: params.printMode,
        printArtPath: params.printArtPath || null,
      })
    )
    .digest("hex")
    .slice(0, 16)
}

/**
 * Item 7 (R03, R12): verifies that a PNG buffer read back from storage has non-zero size,
 * valid PNG signature, and exact expected pixel dimensions.
 */
export async function verifyStoredPrintPngBuffer(
  buffer: Buffer,
  expectedWidthPx: number,
  expectedHeightPx: number
): Promise<void> {
  if (!Buffer.isBuffer(buffer) || buffer.length < 33) {
    throw new PrintStorageVerificationError("Stored print file is empty or truncated.")
  }
  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new PrintStorageVerificationError("Stored print file does not have a valid PNG signature.")
  }
  const meta = await sharp(buffer).metadata()
  if (meta.format !== "png") {
    throw new PrintStorageVerificationError(
      `Stored print file format is "${String(meta.format)}", expected "png".`
    )
  }
  if (meta.width !== expectedWidthPx || meta.height !== expectedHeightPx) {
    throw new PrintStorageVerificationError(
      `Stored print file dimensions ${meta.width}x${meta.height} do not match expected ${expectedWidthPx}x${expectedHeightPx}.`
    )
  }
}

export async function validatePrintArtPngBuffer(
  buf: Buffer,
  label: string,
  minWidthPx: number,
  minHeightPx: number
): Promise<{ buffer: Buffer; width: number; height: number; hasAlpha: boolean }> {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new PrintArtMissingError(`Print artwork "${label}" is not a valid PNG file.`)
  }
  const meta = await sharp(buf).metadata()
  if (meta.format !== "png") {
    throw new PrintArtMissingError(`Print artwork "${label}" is not a PNG.`)
  }
  if (!meta.hasAlpha) {
    throw new PrintArtMissingError(
      `Print artwork "${label}" must be a PNG with transparency (alpha channel).`
    )
  }
  if (!meta.width || !meta.height || meta.width < minWidthPx || meta.height < minHeightPx) {
    throw new PrintArtMissingError(
      `Print artwork "${label}" (${meta.width}x${meta.height}px) is smaller than template print area (${minWidthPx}x${minHeightPx}px).`
    )
  }
  // A file of another shape would be stretched over the product, so refuse it.
  const shapeError = Math.abs(meta.width / meta.height / (minWidthPx / minHeightPx) - 1)
  if (shapeError > 0.01) {
    throw new PrintArtMissingError(
      `Print artwork "${label}" (${meta.width}x${meta.height}px) does not have the shape of the print area (${minWidthPx}x${minHeightPx}px).`
    )
  }
  return {
    buffer: buf,
    width: meta.width,
    height: meta.height,
    hasAlpha: true,
  }
}

/**
 * Loads and validates a design's `print_art` PNG under `data/print/`.
 * Enforces containment inside `data/print/`, no symlinks, PNG signature, transparency (alpha),
 * and minimum pixel dimensions >= template print area.
 */
export async function loadValidatedPrintArtBuffer(
  artPath: string,
  dataDir: string,
  minWidthPx: number,
  minHeightPx: number
): Promise<Buffer> {
  const clean = artPath.trim()
  if (!clean || clean.startsWith("/") || clean.includes("..")) {
    throw new PrintArtMissingError(`Invalid print_art path "${artPath}".`)
  }
  const printRoot = resolve(dataDir, "print")
  const candidate = resolve(dataDir, clean)
  const rel = relative(printRoot, candidate)
  if (!rel || rel.startsWith("..") || rel.startsWith("/") || !existsSync(candidate)) {
    throw new PrintArtMissingError(`Print artwork "${artPath}" not found under data/print/.`)
  }
  const st = lstatSync(candidate)
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new PrintArtMissingError(`Print artwork "${artPath}" must be a regular file (no symlinks).`)
  }
  const realRoot = realpathSync(printRoot)
  const realFile = realpathSync(candidate)
  const realRel = relative(realRoot, realFile)
  if (!realRel || realRel.startsWith("..")) {
    throw new PrintArtMissingError(`Print artwork "${artPath}" escapes data/print/.`)
  }

  const buf = readFileSync(realFile)
  await validatePrintArtPngBuffer(buf, artPath, minWidthPx, minHeightPx)
  return buf
}

/**
 * Loads and validates a `storage:<key>` print_art PNG from Medusa's File Module (S3 or private local disk).
 */
export async function loadValidatedPrintArtFromStorage(
  container: Pick<MedusaContainer, "resolve"> | undefined,
  artPath: string,
  minWidthPx: number,
  minHeightPx: number
): Promise<Buffer> {
  const storageKey = artPath.slice("storage:".length).trim()
  const parsed = parsePrintStorageKey(storageKey, process.env.S3_PREFIX)
  if (!parsed.ok) {
    throw new PrintArtMissingError(`Invalid storage print_art key "${artPath}": ${parsed.error}`)
  }

  let buf: Buffer | null = null
  if (container) {
    try {
      const fileService = container.resolve(Modules.FILE) as IFileModuleService
      const raw = await fileService.getAsBuffer(storageKey)
      buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
    } catch {
      buf = null
    }
  }

  if (!buf) {
    const privateDir = (
      process.env.LOCAL_PRIVATE_UPLOAD_DIR ||
      (process.env.PRIVATE_DATA_ROOT ? `${process.env.PRIVATE_DATA_ROOT.replace(/\/+$/, "")}/uploads` : "uploads/private")
    ).trim()
    const contained = resolveContainedPrivateAssetPath(privateDir, parsed.leaf)
    if (contained.ok) {
      buf = readFileSync(contained.filePath)
    }
  }

  if (!buf) {
    throw new PrintArtMissingError(`Print artwork "${artPath}" could not be loaded from storage.`)
  }

  await validatePrintArtPngBuffer(buf, artPath, minWidthPx, minHeightPx)
  return buf
}

/**
 * Item 23 (R27): Extracts fresh signed URLs for every customer photo upload referenced by a snapshot.
 * Used both on initial print build and when retrying a request with an existing print file.
 */
export function extractSnapshotPhotoSignedUrls(
  snapshot: SnapshotPrintSource,
  options?: {
    nowMs?: number
    baseUrl?: string
    env?: Record<string, string | undefined>
  }
): Record<string, string> {
  const config = snapshot.resolved_config as unknown as PersonaliserConfig
  const answers = (snapshot.canonical_answers || {}) as PersonaliserData
  const out: Record<string, string> = Object.create(null)

  for (const field of config.fields || []) {
    if (field.type !== "photo") continue
    const raw = answers[field.id]
    if (!raw || raw === "later" || typeof raw !== "object" || Array.isArray(raw)) continue
    const photo = raw as PhotoDataValue
    if (!photo.id) continue
    const signed = buildSignedSupplierPhotoUrl(photo.id, {
      nowMs: options?.nowMs,
      baseUrl: options?.baseUrl,
      env: options?.env,
    })
    out[field.id] = signed.url
  }
  return out
}

/**
 * Resolves a private uploaded photo binary from Medusa's private upload store (`PodUpload` + `Modules.FILE`).
 * Enforces `purpose === "personalisation"`, `status === "attached"` (not `"deleting"`), and ownership
 * by `options.orderId` when building a print file for a placed order (Finding 07).
 */
export async function loadPrivateUploadPhoto(
  container: Pick<MedusaContainer, "resolve">,
  uploadId: string,
  options?: { orderId?: string | null }
): Promise<{ buffer: Buffer; contentType: string; width?: number; height?: number } | null> {
  const podService = container.resolve(POD_MODULE) as PodModuleService
  const fileService = container.resolve(Modules.FILE) as IFileModuleService

  const rows = await podService.listPodUploads({ id: uploadId }, { take: 1 })
  const row = rows[0] as
    | {
        id: string
        storage_key: string
        content_type?: string | null
        width?: number
        height?: number
        purpose?: string | null
        status?: string | null
        attached_order_id?: string | null
        attached_entity_type?: string | null
        attached_entity_id?: string | null
      }
    | undefined
  if (!row) return null

  const purpose = row.purpose ?? "personalisation"
  if (purpose !== "personalisation") {
    throw new PrintUploadOwnershipError(
      `Upload "${uploadId}" has purpose "${purpose}" and cannot be used in a print file.`
    )
  }

  if (row.status === "deleting") {
    throw new PrintUploadOwnershipError(
      `Upload "${uploadId}" is marked deleting and cannot be used in a print file.`
    )
  }

  if (options?.orderId) {
    const ownedByOrder =
      row.attached_order_id === options.orderId ||
      (row.attached_entity_type === "order" && row.attached_entity_id === options.orderId)
    if (!ownedByOrder) {
      throw new PrintUploadOwnershipError(
        `Upload "${uploadId}" is not attached to order "${options.orderId}".`
      )
    }
    if (row.status && row.status !== "attached") {
      throw new PrintUploadOwnershipError(
        `Upload "${uploadId}" is not in attached state for order "${options.orderId}".`
      )
    }
  }

  try {
    const buf = await fileService.getAsBuffer(row.storage_key)
    return {
      buffer: Buffer.isBuffer(buf) ? buf : Buffer.from(buf),
      contentType: row.content_type || "image/png",
      width: row.width,
      height: row.height,
    }
  } catch {
    return null
  }
}

/**
 * Share (0..1) of the personalised pixels that the crop to the print box would cut off.
 * Draws the whole stage small, so rotated text and photos are judged by what is really inked.
 */
export function measureOutsidePrintBox(
  stageSvg: string,
  box: { x: number; y: number; w: number; h: number },
  fontFiles: string[]
): number {
  const image = new Resvg(stageSvg, {
    fitTo: { mode: "width", value: 500 },
    font: { fontFiles, loadSystemFonts: false },
  }).render()
  const { width, height } = image
  const px = image.pixels
  // One pixel of slack: anti-aliasing at the very edge is not lost artwork.
  const left = (box.x / 100) * width - 1
  const right = ((box.x + box.w) / 100) * width + 1
  const top = (box.y / 100) * height - 1
  const bottom = ((box.y + box.h) / 100) * height + 1
  let inked = 0
  let cut = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (px[(y * width + x) * 4 + 3] < 64) continue
      inked += 1
      if (x < left || x >= right || y < top || y >= bottom) cut += 1
    }
  }
  return inked === 0 ? 0 : cut / inked
}

/**
 * Builds a print-ready PNG from an order line's immutable `_snapshot` row (never the live template).
 * Composites `print_art` under personalised layers when `print_mode === "art-and-text"`, enforces
 * bounded concurrency (<= 2), timeout (30s), pixel cap, and post-write readback verification.
 */
export async function buildPrintFileFromSnapshot(
  container: Pick<MedusaContainer, "resolve"> | null,
  options: BuildPrintFileOptions
): Promise<BuiltPrintFileResult> {
  const dataDir = resolveRepoDataDir(options.dataDir)
  const snapshot = options.snapshot
  const config = snapshot.resolved_config as unknown as PersonaliserConfig
  const answers = (snapshot.canonical_answers || {}) as PersonaliserData
  const printArea = extractPrintAreaFromSnapshot(snapshot, options.fallbackPrintArea)
  const transparent = printArea.transparent !== false
  // The stage is a square product photo; only the product face inside it goes on paper.
  const spec = resolvePrintSpec(config, printArea, sizeFromVariantKey(options.variantKey))
  const artSpec = resolvePrintArtSpec(config, printArea)
  const { widthPx, heightPx } = computePrintDimensionsPx(
    { ...printArea, width_in: spec.width_in, height_in: spec.height_in, dpi: spec.dpi },
    1,
    options.maxPixelSide
  )

  // Item 26 (R43): check pixel cap BEFORE allocating any render buffers
  assertPrintPixelCap(printArea, widthPx, heightPx)

  // Item 1 & 2: determine print_mode & print_art
  const cfgAny = snapshot.resolved_config as Record<string, unknown>
  const printMode: "art-and-text" | "text-only" =
    options.printMode ||
    (cfgAny.print_mode === "text-only" ? "text-only" : "art-and-text")
  const snapPrintArt = resolvePrintArtPath(
    config,
    answers,
    cfgAny.print_art && typeof cfgAny.print_art === "object"
      ? (cfgAny.print_art as Record<string, string>)
      : null,
    snapshot.template_handle
  )
  const printArtPath = options.printArtPath !== undefined ? options.printArtPath : snapPrintArt

  let printArtBuffer: Buffer | null = null
  if (printMode === "art-and-text") {
    if (!printArtPath || !printArtPath.trim()) {
      throw new PrintArtMissingError(
        `print_art_missing: design for template "${snapshot.template_handle}" uses art-and-text mode but has no print_art file.`
      )
    }
    if (printArtPath.startsWith("storage:")) {
      printArtBuffer = await loadValidatedPrintArtFromStorage(
        container ?? undefined,
        printArtPath,
        artSpec.widthPx,
        artSpec.heightPx
      )
    } else {
      printArtBuffer = await loadValidatedPrintArtBuffer(
        printArtPath,
        dataDir,
        artSpec.widthPx,
        artSpec.heightPx
      )
    }
  }

  const timeoutMs =
    typeof options.timeoutMs === "number" && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_PRINT_RENDER_TIMEOUT_MS

  return runLargeRenderAlone(widthPx * heightPx, () => withPrintRenderSlotAndTimeout(timeoutMs, async () => {
    if (options.renderDelayMs && options.renderDelayMs > 0) {
      await new Promise((r) => setTimeout(r, options.renderDelayMs))
    }

    const fontBundle = loadTemplateFontBundle(config, dataDir)
    const manualReviewReasons: string[] = []
    const photoDataUris: Record<string, string> = Object.create(null)
    const photoSignedUrls = extractSnapshotPhotoSignedUrls(snapshot, {
      nowMs: options.nowMs,
      baseUrl: options.baseUrl,
      env: options.env,
    })

    if (snapshot.low_resolution) {
      manualReviewReasons.push("Uploaded photo is below the template minimum resolution.")
    }

    // A person looks at brand names, hateful text and every photo before anything is printed.
    const typed = Object.values(answers).flatMap((v) =>
      typeof v === "string" ? [v] : Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []
    )
    for (const term of findBlockedTerms(typed, [...loadBlockedTerms(dataDir), ...loadReviewTerms(dataDir)])) {
      manualReviewReasons.push(`Customer text contains "${term}". Check it before printing.`)
    }

    // Resolve any uploaded photos from the private upload store
    for (const field of config.fields || []) {
      if (field.type !== "photo") continue
      const raw = answers[field.id]
      if (!raw || raw === "later" || typeof raw !== "object" || Array.isArray(raw)) continue
      const photo = raw as PhotoDataValue
      if (!photo.id) continue

      const loaded = options.loadPhotoBinary
        ? await options.loadPhotoBinary(photo.id)
        : container
          ? await loadPrivateUploadPhoto(container, photo.id, { orderId: options.orderId })
          : null

      if (loaded) {
        manualReviewReasons.push(`Customer photo for "${field.label}". Check it before printing.`)
        photoDataUris[photo.id] = `data:${loaded.contentType};base64,${loaded.buffer.toString("base64")}`
        if (
          field.minPx &&
          loaded.width &&
          loaded.height &&
          Math.min(loaded.width, loaded.height) < field.minPx
        ) {
          const msg = `Photo for "${field.label}" (${loaded.width}x${loaded.height}px) is below minimum ${field.minPx}px.`
          if (!manualReviewReasons.includes(msg)) {
            manualReviewReasons.push(msg)
          }
        }
      } else {
        manualReviewReasons.push(
          `Uploaded photo "${photo.id}" for "${field.label}" could not be loaded from private store.`
        )
      }
    }

    // Inline local choice/overlay images from data/img so resvg renders them deterministically
    const choiceImageUrlResolver = (src: string): string => {
      const clean = src.trim().replace(/^\/+/, "")
      const abs = resolve(dataDir, clean)
      const imgRoot = resolve(dataDir, "img")
      if (abs.startsWith(imgRoot) && existsSync(abs)) {
        const buf = readFileSync(abs)
        return `data:${mimeFromExt(abs)};base64,${buf.toString("base64")}`
      }
      return ""
    }

    const textFits: Record<string, FitTextResult> = Object.create(null)

    const svg = buildPreviewSvgString(config, answers, {
      printArea,
      fontMeasurers: fontBundle.measurers,
      fontFamilyOverrides: fontBundle.fontFamilyOverrides,
      transparentBackground: printArtBuffer ? true : transparent,
      backgroundFill: !printArtBuffer && !transparent ? "#ffffff" : undefined,
      viewBox: spec.box,
      photoUrlResolver: (id) => photoDataUris[id] || "",
      choiceImageUrlResolver,
      idPrefix: `print-${safeSlug(options.lineItemId)}`,
      onTextFit: (fieldId, fit) => {
        textFits[fieldId] = fit
        if (fit.overflowed) {
          manualReviewReasons.push(
            `Text field "${fieldId}" exceeds available width at minimum font size (${fit.minSize.toFixed(1)}).`
          )
        }
        if (fit.hitMaxLength) {
          manualReviewReasons.push(
            `Text field "${fieldId}" reached its maximum character limit.`
          )
        }
      },
    })

    const outside = measureOutsidePrintBox(
      buildPreviewSvgString(config, answers, {
        printArea,
        fontMeasurers: fontBundle.measurers,
        fontFamilyOverrides: fontBundle.fontFamilyOverrides,
        transparentBackground: true,
        photoUrlResolver: (id) => photoDataUris[id] || "",
        choiceImageUrlResolver,
      }),
      spec.box,
      fontBundle.fontFiles
    )
    if (outside > 0.005) {
      manualReviewReasons.push(
        `${(outside * 100).toFixed(1)}% of the personalization falls outside the printed area.`
      )
    }

    // Render personalised SVG layer with exact template TTF fonts via resvg
    const resvg = new Resvg(svg, {
      fitTo: { mode: "width", value: widthPx },
      background: !printArtBuffer && !transparent ? "#ffffff" : undefined,
      font: {
        fontFiles: fontBundle.fontFiles,
        loadSystemFonts: false,
      },
    })
    const rawPersonalisedPng = Buffer.from(resvg.render().asPng())

    const pMeta = await sharp(rawPersonalisedPng).metadata()
    let personalisedLayer: Buffer = rawPersonalisedPng
    if (pMeta.width !== widthPx || pMeta.height !== heightPx) {
      personalisedLayer = await sharp(rawPersonalisedPng)
        .resize(widthPx, heightPx, {
          fit: "contain",
          background:
            printArtBuffer || transparent
              ? { r: 0, g: 0, b: 0, alpha: 0 }
              : { r: 255, g: 255, b: 255, alpha: 1 },
        })
        .png()
        .toBuffer()
    }

    // Item 1: composite print_art UNDER personalised layer when present
    let pngBuffer: Buffer = personalisedLayer
    let compositedPrintArt = false
    if (printArtBuffer) {
      // One artwork file covers every size of the design: cut out the part this size prints.
      const artMeta = await sharp(printArtBuffer).metadata()
      const artW = artMeta.width ?? artSpec.widthPx
      const artH = artMeta.height ?? artSpec.heightPx
      const left = Math.round(((spec.box.x - artSpec.box.x) / artSpec.box.w) * artW)
      const top = Math.round(((spec.box.y - artSpec.box.y) / artSpec.box.h) * artH)
      const baseArt = await sharp(printArtBuffer)
        .extract({
          left,
          top,
          width: Math.min(artW - left, Math.round((spec.box.w / artSpec.box.w) * artW)),
          height: Math.min(artH - top, Math.round((spec.box.h / artSpec.box.h) * artH)),
        })
        .resize(widthPx, heightPx, { fit: "fill" })
        .ensureAlpha()
        .png()
        .toBuffer()

      pngBuffer = await sharp(baseArt)
        .composite([{ input: personalisedLayer, top: 0, left: 0 }])
        .png()
        .toBuffer()
      compositedPrintArt = true
    }

    const orderSlug = safeSlug(options.orderNumber || options.orderId)
    const lineSlug = safeSlug(options.lineItemId)
    const genSuffix =
      options.requestId || options.generation
        ? `_${safeSlug(options.requestId || `g${options.generation || 1}`)}_g${options.generation || 1}`
        : ""
    // Item 22 (R29): key matches strict ^[A-Za-z0-9._-]+$ (no slashes!)
    const filename = `flprint_${orderSlug}_${lineSlug}${genSuffix}.png`
    if (!isValidAssetKey(filename)) {
      throw new PrintStorageVerificationError(`Generated print filename "${filename}" is invalid.`)
    }

    // Write print file under durable PRIVATE_DATA_ROOT/print in prod (or logs/fulfil/print in dev)
    const env = options.env ?? process.env
    const devPrintDir = resolvePrivatePrintDir(options.devPrintDir, env)
    mkdirSync(devPrintDir, { recursive: true })
    const devPath = join(devPrintDir, filename)
    writeFileSync(devPath, pngBuffer)

    // Item 7 (R03, R12): store private copy, NEVER swallow error or write fallback key,
    // and ALWAYS verify readback (size > 0, PNG signature, exact width x height)
    let storageKey = filename
    const useFileModule =
      Boolean(container) &&
      !options.skipPrivateFileStore &&
      (Boolean(options.forceFileModuleStore) || env.NODE_ENV === "production")

    if (useFileModule && container) {
      const fileService = container.resolve(Modules.FILE) as IFileModuleService
      const created = await fileService.createFiles({
        filename: basename(filename),
        mimeType: "image/png",
        content: pngBuffer.toString("binary"),
        access: "private",
      })
      const parsedKey = created?.id ? parsePrintStorageKey(created.id, env.S3_PREFIX) : null
      if (!created?.id || !parsedKey?.ok) {
        throw new PrintStorageVerificationError(
          `Private file storage did not return a valid asset key (got "${String(created?.id)}").`
        )
      }
      storageKey = created.id
      const readBackRaw = await fileService.getAsBuffer(storageKey)
      const readBackBuf = Buffer.isBuffer(readBackRaw) ? readBackRaw : Buffer.from(readBackRaw)
      await verifyStoredPrintPngBuffer(readBackBuf, widthPx, heightPx)
    } else {
      const privateDir = resolve(devPrintDir, "../private")
      mkdirSync(privateDir, { recursive: true })
      const privateFilePath = join(privateDir, filename)
      writeFileSync(privateFilePath, pngBuffer)

      const contained = resolveContainedPrivateAssetPath(privateDir, filename)
      if (!contained.ok) {
        throw new PrintStorageVerificationError(contained.error)
      }
      const readBackBuf = readFileSync(contained.filePath)
      await verifyStoredPrintPngBuffer(readBackBuf, widthPx, heightPx)
    }

    const signed = buildSignedPrintAssetUrl(storageKey, {
      nowMs: options.nowMs,
      baseUrl: options.baseUrl,
      env,
    })

    const printSpecHash = computePrintSpecHash({
      supplierCode: "any",
      templateHandle: snapshot.template_handle,
      widthPx,
      heightPx,
      transparent,
      printMode,
      printArtPath: printArtPath || null,
    })

    return {
      storageKey,
      devPath,
      widthPx,
      heightPx,
      transparent,
      compositedPrintArt,
      printSpecHash,
      fontHashes: fontBundle.fontHashes,
      svg,
      pngBuffer,
      signedUrl: signed.url,
      signedExpiresAt: signed.expiresAt,
      photoSignedUrls,
      manualReview: manualReviewReasons.length > 0,
      manualReviewReasons,
      textFits,
    }
  }))
}
