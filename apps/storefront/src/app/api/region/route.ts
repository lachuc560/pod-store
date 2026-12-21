import { NextResponse } from "next/server"
import {
  guardMutatingRequest,
  readBoundedJsonBody,
} from "@/lib/api-guard"
import { REGION_SCHEMA } from "@/lib/api-schemas"
import {
  buildSessionCookieOptions,
  COUNTRY_COOKIE_NAME,
  CURRENCY_COOKIE_NAME,
  REGION_COOKIE_NAME,
} from "@/lib/cookie-options"
import { fetchStoreRegions, resolveActiveRegion } from "@/lib/regions"

export async function POST(req: Request) {
  const blocked = guardMutatingRequest(req, { expectedContentType: "json" })
  if (blocked) return blocked

  const parsed = await readBoundedJsonBody<Record<string, unknown>>(req, { schema: REGION_SCHEMA })
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status })
  }
  const body = parsed.data

  const requestedRegionId =
    typeof body.region_id === "string" ? body.region_id.trim() : null
  const requestedCountry =
    typeof body.country_code === "string" ? body.country_code.trim().toUpperCase() : null

  const regions = await fetchStoreRegions()
  const active = resolveActiveRegion(regions, {
    regionId: requestedRegionId,
    countryCode: requestedCountry,
  })

  const opts = buildSessionCookieOptions(req)
  const response = NextResponse.json({ region: active }, { status: 200 })
  response.cookies.set(COUNTRY_COOKIE_NAME, active.countryCode, opts)
  response.cookies.set(CURRENCY_COOKIE_NAME, active.currencyCode, opts)
  if (active.regionId) {
    response.cookies.set(REGION_COOKIE_NAME, active.regionId, opts)
  }
  return response
}
