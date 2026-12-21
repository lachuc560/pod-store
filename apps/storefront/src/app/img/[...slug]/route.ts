import { extname, resolve, sep } from "node:path"
import { type NextRequest, NextResponse } from "next/server"
import {
  chooseImageFormat,
  getDataImgDir,
  MIME_BY_EXT,
  renderOrGetCachedImage,
  snapImageWidth,
} from "@/lib/image-cache"

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ slug: string[] }> }
) {
  const { slug } = await context.params
  if (!Array.isArray(slug) || slug.length === 0) {
    return NextResponse.json({ error: "Not found" }, { status: 404 })
  }

  const baseDir = getDataImgDir()
  const safePath = resolve(baseDir, ...slug)
  if (!safePath.startsWith(baseDir + sep)) {
    return NextResponse.json({ error: "Invalid path" }, { status: 400 })
  }

  const ext = extname(safePath).toLowerCase()
  if (!MIME_BY_EXT[ext]) {
    return NextResponse.json({ error: "Unsupported file type" }, { status: 404 })
  }

  const targetWidth = snapImageWidth(req.nextUrl.searchParams.get("w"))
  const rawQ = Number(req.nextUrl.searchParams.get("q") || 78)
  const quality = Number.isFinite(rawQ) ? Math.min(90, Math.max(40, Math.round(rawQ))) : 78
  const { format, contentType } = chooseImageFormat(req.headers.get("accept"), ext)

  const result = await renderOrGetCachedImage({
    slug,
    width: targetWidth,
    quality,
    format,
    contentType,
  })
  if (!result) {
    return NextResponse.json({ error: "Image not found" }, { status: 404 })
  }

  return new NextResponse(new Uint8Array(result.data), {
    status: 200,
    headers: {
      "Content-Type": result.contentType,
      "Cache-Control": "public, max-age=31536000, immutable",
      Vary: "Accept",
    },
  })
}
