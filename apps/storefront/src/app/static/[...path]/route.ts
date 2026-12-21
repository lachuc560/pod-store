import { NextResponse } from "next/server"
import { getBackendUrl } from "@/lib/search"

export const dynamic = "force-dynamic"

const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/
const ALLOWED_MIME_PREFIXES = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"]

export async function GET(
  _request: Request,
  context: { params: Promise<{ path: string[] }> }
) {
  const { path } = await context.params
  const segments = Array.isArray(path) ? path : []
  if (
    segments.length === 0 ||
    segments.some((s) => !s || s === "." || s === ".." || !SAFE_SEGMENT_RE.test(s))
  ) {
    return NextResponse.json({ error: "Invalid asset path." }, { status: 400 })
  }

  const upstreamUrl = `${getBackendUrl().replace(/\/+$/, "")}/static/${segments.join("/")}`
  try {
    const res = await fetch(upstreamUrl, {
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) {
      return NextResponse.json({ error: "Asset not found." }, { status: res.status === 404 ? 404 : 502 })
    }
    const contentType = (res.headers.get("content-type") || "application/octet-stream").toLowerCase()
    const safeType = ALLOWED_MIME_PREFIXES.some((prefix) => contentType.startsWith(prefix))
      ? contentType
      : "application/octet-stream"
    const body = await res.arrayBuffer()
    return new NextResponse(body, {
      status: 200,
      headers: {
        "Content-Type": safeType,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    })
  } catch {
    return NextResponse.json({ error: "Asset service unavailable." }, { status: 502 })
  }
}
