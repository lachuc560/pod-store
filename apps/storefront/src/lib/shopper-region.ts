import { cookies } from "next/headers"
import { COUNTRY_COOKIE_NAME, REGION_COOKIE_NAME } from "./cookie-options"
import { fetchStoreRegions } from "./medusa"

/** The region and country prices and delivery dates are shown for: saved choice, else the US. */
export async function resolveShopperRegion(): Promise<{
  regionId: string | undefined
  country: string
}> {
  const cookieStore = await cookies()
  const preferredRegionId = cookieStore.get(REGION_COOKIE_NAME)?.value?.trim() || null
  const preferredCountry = cookieStore.get(COUNTRY_COOKIE_NAME)?.value?.trim().toUpperCase() || null

  const regionsRes = await fetchStoreRegions()
  const activeRegion =
    regionsRes.ok && regionsRes.regions.length > 0
      ? (preferredRegionId
          ? regionsRes.regions.find((r) => r.id === preferredRegionId)
          : undefined) ||
        (preferredCountry
          ? regionsRes.regions.find((r) =>
              (r.countries || []).some((c) => c.iso_2?.toUpperCase() === preferredCountry)
            )
          : undefined) ||
        regionsRes.regions.find((r) =>
          (r.countries || []).some((c) => c.iso_2?.toUpperCase() === "US")
        ) ||
        regionsRes.regions[0]
      : null

  const country =
    (preferredCountry &&
    activeRegion?.countries?.some((c) => c.iso_2?.toUpperCase() === preferredCountry)
      ? preferredCountry
      : null) ||
    activeRegion?.countries?.find((c) => c.iso_2?.toUpperCase() === "US")?.iso_2?.toUpperCase() ||
    activeRegion?.countries?.[0]?.iso_2?.toUpperCase() ||
    "US"

  return { regionId: activeRegion?.id, country }
}
