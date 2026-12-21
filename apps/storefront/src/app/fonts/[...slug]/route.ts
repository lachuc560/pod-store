import { readFile } from "node:fs/promises"
import { extname, resolve, sep } from "node:path"
import { type NextRequest, NextResponse } from "next/server"

const MIME_BY_EXT: Record<string, string> = {
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
}

function getDataFontsDir(): string {
  return resolve(process.cwd(), "../../data/fonts")
}

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ slug: string[] }> }
) {
  const { slug } = await context.params
  if (!Array.isArray(slug) || slug.length === 0) {
    return NextResponse.json({ error: "Not found" }, { status: 404 })
  }

  const baseDir = getDataFontsDir()
  const safePath = resolve(baseDir, ...slug)
  if (!safePath.startsWith(baseDir + sep)) {
    return NextResponse.json({ error: "Invalid path" }, { status: 400 })
  }

  const ext = extname(safePath).toLowerCase()
  const contentType = MIME_BY_EXT[ext]
  if (!contentType) {
    return NextResponse.json({ error: "Unsupported font file type" }, { status: 404 })
  }

  try {
    const fileBuffer = await readFile(safePath)
    return new NextResponse(fileBuffer, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=86400, immutable",
      },
    })
  } catch {
    return NextResponse.json({ error: "Font not found" }, { status: 404 })
  }
}
