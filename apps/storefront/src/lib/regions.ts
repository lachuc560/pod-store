import { getBackendUrl, getPublishableKey } from "./search"

export interface StoreRegionCountry {
  iso_2: string
  display_name: string
}

export interface StoreRegionOption {
  id: string
  name: string
  currency_code: string
  country_code: string
  label: string
  countries: StoreRegionCountry[]
}

export interface ActiveRegionSelection {
  regionId: string | null
  countryCode: string
  currencyCode: string
  regionName: string
  label: string
}

const DEFAULT_FALLBACK_REGION: StoreRegionOption = {
  id: "default-us",
  name: "United States",
  currency_code: "USD",
  country_code: "US",
  label: "United States (USD)",
  countries: [{ iso_2: "US", display_name: "United States" }],
}

export function formatRegionLabel(regionName: string, currencyCode: string): string {
  return `${regionName} (${currencyCode.toUpperCase()})`
}

export function normalizeRegionsResponse(raw: unknown): StoreRegionOption[] {
  const regions =
    raw && typeof raw === "object" && Array.isArray((raw as { regions?: unknown }).regions)
      ? ((raw as { regions: Array<Record<string, unknown>> }).regions ?? [])
      : []

  const options: StoreRegionOption[] = []
  for (const reg of regions) {
    const id = typeof reg.id === "string" ? reg.id.trim() : ""
    const name = typeof reg.name === "string" && reg.name.trim() ? reg.name.trim() : "United States"
    const currencyCode =
      typeof reg.currency_code === "string" && reg.currency_code.trim()
        ? reg.currency_code.trim().toUpperCase()
        : "USD"
    const rawCountries = Array.isArray(reg.countries)
      ? (reg.countries as Array<Record<string, unknown>>)
      : []
    const countries: StoreRegionCountry[] = rawCountries
      .map((c) => {
        const iso = typeof c.iso_2 === "string" ? c.iso_2.trim().toUpperCase() : ""
        const displayName =
          typeof c.display_name === "string" && c.display_name.trim()
            ? c.display_name.trim()
            : typeof c.name === "string" && c.name.trim()
              ? c.name.trim()
              : iso
        return iso ? { iso_2: iso, display_name: displayName } : null
      })
      .filter((c): c is StoreRegionCountry => Boolean(c))

    const primaryCountry = countries[0]?.iso_2 || "US"
    if (!id) continue
    options.push({
      id,
      name,
      currency_code: currencyCode,
      country_code: primaryCountry,
      label: formatRegionLabel(name, currencyCode),
      countries,
    })
  }

  return options.length > 0 ? options : [DEFAULT_FALLBACK_REGION]
}

export function resolveActiveRegion(
  regions: StoreRegionOption[],
  preferred?: { regionId?: string | null; countryCode?: string | null }
): ActiveRegionSelection {
  const list = regions.length > 0 ? regions : [DEFAULT_FALLBACK_REGION]
  let match: StoreRegionOption | undefined

  if (preferred?.regionId) {
    match = list.find((r) => r.id === preferred.regionId)
  }
  if (!match && preferred?.countryCode) {
    const cc = preferred.countryCode.trim().toUpperCase()
    match = list.find(
      (r) => r.country_code === cc || r.countries.some((c) => c.iso_2 === cc)
    )
  }
  const chosen = match || list[0]
  return {
    regionId: chosen.id === "default-us" ? null : chosen.id,
    countryCode: chosen.country_code,
    currencyCode: chosen.currency_code,
    regionName: chosen.name,
    label: chosen.label,
  }
}

export async function fetchStoreRegions(
  fetchImpl: typeof fetch = fetch
): Promise<StoreRegionOption[]> {
  const headers: Record<string, string> = { Accept: "application/json" }
  const pk = getPublishableKey()
  if (pk) headers["x-publishable-api-key"] = pk

  try {
    const res = await fetchImpl(`${getBackendUrl()}/store/regions`, {
      headers,
      next: { revalidate: 300, tags: ["regions"] },
    })
    if (!res.ok) return [DEFAULT_FALLBACK_REGION]
    const data = (await res.json()) as unknown
    return normalizeRegionsResponse(data)
  } catch {
    return [DEFAULT_FALLBACK_REGION]
  }
}
