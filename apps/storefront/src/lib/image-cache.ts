import { readFile } from "node:fs/promises"
import { extname, resolve, sep } from "node:path"
import sharp from "sharp"

export const MIME_BY_EXT: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
}

const RASTER_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp", ".avif"])
const ALLOWED_WIDTHS = [96, 160, 240, 320, 480, 640, 800, 1080, 1280]
const MAX_CACHE_ENTRIES = 250

const globalForImageCache = globalThis as typeof globalThis & {
  __podImageCache?: Map<string, { data: Buffer; contentType: string }>
  __podImageInflight?: Map<string, Promise<{ data: Buffer; contentType: string } | null>>
}

const imageCache =
  globalForImageCache.__podImageCache ??
  (globalForImageCache.__podImageCache = new Map<string, { data: Buffer; contentType: string }>())
const inflight =
  globalForImageCache.__podImageInflight ??
  (globalForImageCache.__podImageInflight = new Map<
    string,
    Promise<{ data: Buffer; contentType: string } | null>
  >())

export function getDataImgDir(): string {
  return resolve(process.cwd(), "../../data/img")
}

export function snapImageWidth(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === "") return null
  const num = typeof raw === "number" ? raw : Number(raw)
  if (!Number.isFinite(num) || num <= 0) return null
  for (const bucket of ALLOWED_WIDTHS) {
    if (num <= bucket) return bucket
  }
  return ALLOWED_WIDTHS[ALLOWED_WIDTHS.length - 1]
}

export function chooseImageFormat(
  acceptHeader: string | null,
  fallbackExt: string
): { format: "avif" | "webp" | "original"; contentType: string } {
  const accept = (acceptHeader || "").toLowerCase()
  if (accept.includes("image/avif")) {
    return { format: "avif", contentType: "image/avif" }
  }
  if (accept.includes("image/webp")) {
    return { format: "webp", contentType: "image/webp" }
  }
  return {
    format: "original",
    contentType: MIME_BY_EXT[fallbackExt] || "application/octet-stream",
  }
}

function cacheSet(key: string, value: { data: Buffer; contentType: string }) {
  if (imageCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = imageCache.keys().next().value
    if (oldestKey !== undefined) imageCache.delete(oldestKey)
  }
  imageCache.set(key, value)
}

export async function renderOrGetCachedImage(params: {
  slug: string[]
  width: number | null
  quality: number
  format: "avif" | "webp" | "original"
  contentType: string
}): Promise<{ data: Buffer; contentType: string } | null> {
  const baseDir = getDataImgDir()
  const safePath = resolve(baseDir, ...params.slug)
  if (!safePath.startsWith(baseDir + sep)) {
    return null
  }

  const ext = extname(safePath).toLowerCase()
  const baseContentType = MIME_BY_EXT[ext]
  if (!baseContentType) return null

  const effectiveFormat = RASTER_EXTS.has(ext) ? params.format : "original"
  const effectiveContentType = RASTER_EXTS.has(ext) ? params.contentType : baseContentType
  const cacheKey = `${safePath}|w=${params.width ?? "orig"}|f=${effectiveFormat}|q=${params.quality}`

  const cached = imageCache.get(cacheKey)
  if (cached) return cached

  const existing = inflight.get(cacheKey)
  if (existing) return existing

  const work = (async () => {
    try {
      const fileBuffer = await readFile(safePath)
      if (!RASTER_EXTS.has(ext) || (effectiveFormat === "original" && !params.width)) {
        const res = { data: fileBuffer, contentType: baseContentType }
        cacheSet(cacheKey, res)
        return res
      }

      let pipeline = sharp(fileBuffer).rotate()
      if (params.width) {
        pipeline = pipeline.resize({ width: params.width, withoutEnlargement: true })
      }

      let output: Buffer
      if (effectiveFormat === "avif") {
        output = await pipeline.avif({ quality: Math.min(params.quality, 28), effort: 2 }).toBuffer()
      } else if (effectiveFormat === "webp") {
        output = await pipeline.webp({ quality: Math.min(params.quality, 70) }).toBuffer()
      } else {
        output = await pipeline.toBuffer()
      }

      const res = { data: output, contentType: effectiveContentType }
      cacheSet(cacheKey, res)
      return res
    } catch {
      return null
    } finally {
      inflight.delete(cacheKey)
    }
  })()

  inflight.set(cacheKey, work)
  return work
}

export async function warmLocalImageAvif(imgPath: string, width: number): Promise<void> {
  if (!imgPath.startsWith("/img/")) return
  const clean = imgPath.split("?")[0].slice("/img/".length)
  if (!clean) return
  const slug = clean.split("/").filter(Boolean)
  if (slug.length === 0) return
  await renderOrGetCachedImage({
    slug,
    width: snapImageWidth(width),
    quality: 78,
    format: "avif",
    contentType: "image/avif",
  })
}
