import { cookies } from "next/headers"
import { NextResponse } from "next/server"
import { buildBffAuthHeaders } from "@/lib/api-guard"
import {
  isValidOwnerToken,
  UPLOAD_OWNER_COOKIE,
  UPLOAD_OWNER_HEADER,
} from "@/lib/cookie-options"
import { getBackendUrl, getPublishableKey } from "@/lib/search"

const SAFE_UPLOAD_ID = /^[a-zA-Z0-9_-]{8,100}$/

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params
  const safeId = id?.trim()
  if (!safeId || !SAFE_UPLOAD_ID.test(safeId)) {
    return NextResponse.json(
      { error: "Photo not found." },
      { status: 404, headers: { "Cache-Control": "no-store" } }
    )
  }

  const urlObj = new URL(request.url)
  const exp = urlObj.searchParams.get("exp")?.trim()
  const sig = urlObj.searchParams.get("sig")?.trim()
  const qs = new URLSearchParams()
  if (exp && sig) {
    qs.set("exp", exp)
    qs.set("sig", sig)
  }

  const store = await cookies()
  const rawOwner = store.get(UPLOAD_OWNER_COOKIE)?.value?.trim() || ""
  const ownerToken = isValidOwnerToken(rawOwner) ? rawOwner : null

  const headers: Record<string, string> = {
    ...buildBffAuthHeaders(request),
  }
  const pk = getPublishableKey()
  if (pk) headers["x-publishable-api-key"] = pk
  if (ownerToken) headers[UPLOAD_OWNER_HEADER] = ownerToken

  try {
    const target = `${getBackendUrl()}/store/pod/uploads/${encodeURIComponent(safeId)}${qs.toString() ? `?${qs.toString()}` : ""}`
    const res = await fetch(target, { headers, cache: "no-store" })
    if (!res.ok) {
      return NextResponse.json(
        { error: res.status === 403 ? "Not authorized to read this photo." : "Photo not found." },
        { status: res.status === 403 ? 403 : 404, headers: { "Cache-Control": "no-store" } }
      )
    }
    const contentType = res.headers.get("content-type") || "image/jpeg"
    const body = await res.arrayBuffer()
    return new NextResponse(body, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      },
    })
  } catch {
    return NextResponse.json(
      { error: "Photo service unavailable." },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    )
  }
}
