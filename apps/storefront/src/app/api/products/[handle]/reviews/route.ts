import { type NextRequest, NextResponse } from "next/server"
import { forwardShopperIpHeaders } from "@/lib/api-guard"
import { getBackendUrl, getPublishableKey } from "@/lib/search"

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ handle: string }> }
) {
  const { handle } = await context.params
  const sp = req.nextUrl.searchParams.toString()
  const headers: Record<string, string> = {
    ...forwardShopperIpHeaders(req),
    Accept: "application/json",
  }
  const pk = getPublishableKey()
  if (pk) headers["x-publishable-api-key"] = pk

  try {
    const upstream = await fetch(
      `${getBackendUrl()}/store/pod/products/${encodeURIComponent(handle)}/reviews${sp ? `?${sp}` : ""}`,
      { headers, cache: "no-store" }
    )
    const json = (await upstream.json().catch(() => ({}))) as Record<string, unknown>
    return NextResponse.json(json, { status: upstream.status })
  } catch {
    return NextResponse.json({ error: "Reviews service unavailable." }, { status: 503 })
  }
}
