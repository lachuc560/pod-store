export interface StoreRegionCountry {
  iso_2: string
  display_name?: string
}

export interface StoreRegion {
  id: string
  name: string
  currency_code: string
  countries?: StoreRegionCountry[]
}

export type RegionsResult =
  | { ok: true; regions: StoreRegion[] }
  | { ok: false; error: string }

interface FetchRegionsOptions {
  backendUrl?: string
  publishableKey?: string
  fetchImpl?: typeof fetch
}

export async function fetchStoreRegions(
  options: FetchRegionsOptions = {}
): Promise<RegionsResult> {
  const backendUrl =
    options.backendUrl ??
    process.env.MEDUSA_BACKEND_URL ??
    process.env.NEXT_PUBLIC_MEDUSA_BACKEND_URL ??
    "http://localhost:59000"

  const publishableKey =
    options.publishableKey ??
    process.env.MEDUSA_PUBLISHABLE_KEY ??
    process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY ??
    ""

  const fetchFn = options.fetchImpl ?? fetch

  const headers: Record<string, string> = {
    Accept: "application/json",
  }
  if (publishableKey) {
    headers["x-publishable-api-key"] = publishableKey
  }

  try {
    const response = await fetchFn(`${backendUrl.replace(/\/+$/, "")}/store/regions`, {
      method: "GET",
      headers,
      next: { revalidate: 300, tags: ["regions", "catalog"] },
    } as RequestInit)

    if (!response.ok) {
      return {
        ok: false,
        error: `Backend responded with HTTP ${response.status}.`,
      }
    }

    const payload = (await response.json()) as { regions?: StoreRegion[] }
    const regions = Array.isArray(payload.regions) ? payload.regions : []
    return { ok: true, regions }
  } catch (err) {
    const message = err instanceof Error ? err.message : "Network error"
    return {
      ok: false,
      error: `Could not reach the store backend (${message}).`,
    }
  }
}
