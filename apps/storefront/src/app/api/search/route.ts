import { type NextRequest, NextResponse } from "next/server"
import { buildBffAuthHeaders } from "@/lib/api-guard"
import { getBackendUrl, getPublishableKey } from "@/lib/search"

export async function GET(req: NextRequest) {
  const queryString = req.nextUrl.searchParams.toString()
  const target = `${getBackendUrl()}/store/pod/search${queryString ? `?${queryString}` : ""}`
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...buildBffAuthHeaders(req),
  }
  const pk = getPublishableKey()
  if (pk) headers["x-publishable-api-key"] = pk

  try {
    const res = await fetch(target, { headers, cache: "no-store" })
    const data = await res.json().catch(() => ({ error: "Invalid response from backend" }))
    return NextResponse.json(data, { status: res.status })
  } catch {
    return NextResponse.json(
      {
        error: "Search service unavailable",
      },
      { status: 503 }
    )
  }
}
