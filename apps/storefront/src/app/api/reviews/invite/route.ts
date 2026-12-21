import { type NextRequest, NextResponse } from "next/server"
import { buildBffAuthHeaders } from "@/lib/api-guard"
import { getBackendUrl, getPublishableKey } from "@/lib/search"

export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get("token")?.trim() || ""
  if (!token) {
    return NextResponse.json({ valid: false, error: "Review link token is required." }, { status: 400 })
  }

  const headers: Record<string, string> = {
    Accept: "application/json",
    ...buildBffAuthHeaders(req),
  }
  const pk = getPublishableKey()
  if (pk) headers["x-publishable-api-key"] = pk

  try {
    const upstream = await fetch(
      `${getBackendUrl()}/store/pod/reviews/invite?token=${encodeURIComponent(token)}`,
      { headers, cache: "no-store" }
    )
    const json = (await upstream.json().catch(() => ({}))) as Record<string, unknown>
    return NextResponse.json(json, { status: upstream.status })
  } catch {
    return NextResponse.json({ valid: false, error: "Reviews service unavailable." }, { status: 503 })
  }
}
