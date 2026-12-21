import type { MegaMenuGroupData } from "@/lib/mega-menu"

let cachedMenuGroupsPromise: Promise<MegaMenuGroupData[]> | null = null

export function fetchMegaMenuGroupsOnce(): Promise<MegaMenuGroupData[]> {
  if (!cachedMenuGroupsPromise) {
    cachedMenuGroupsPromise = fetch("/api/menu")
      .then((res) =>
        res.ok ? (res.json() as Promise<{ groups?: MegaMenuGroupData[] }>) : { groups: [] }
      )
      .then((data) => (Array.isArray(data.groups) ? data.groups : []))
      .catch(() => {
        cachedMenuGroupsPromise = null
        return []
      })
  }
  return cachedMenuGroupsPromise
}
