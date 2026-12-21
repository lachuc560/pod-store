"use client"

import { useEffect, useState, type ComponentType } from "react"
import type { SearchProductHit } from "@/lib/search"
import type { HomePickedForYouGridProps } from "./HomePickedForYouGrid"

const RECENTLY_VIEWED_KEY = "pod_store_recently_viewed"

export function HomePickedForYou({
  freeShippingThreshold = null,
  personalisedTypes,
}: {
  freeShippingThreshold?: number | null
  personalisedTypes: Record<string, boolean>
}) {
  const [items, setItems] = useState<SearchProductHit[]>([])
  const [GridComp, setGridComp] = useState<ComponentType<HomePickedForYouGridProps> | null>(null)

  useEffect(() => {
    let ids: string[] = []
    try {
      const raw = window.localStorage.getItem(RECENTLY_VIEWED_KEY)
      const parsed = raw ? (JSON.parse(raw) as unknown) : []
      if (Array.isArray(parsed)) {
        ids = parsed
          .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
          .slice(0, 5)
      }
    } catch {
      ids = []
    }
    if (ids.length === 0) return

    let active = true
    void Promise.all([
      import("./HomePickedForYouGrid").then((m) => m.HomePickedForYouGrid),
      fetch(`/api/search?ids=${encodeURIComponent(ids.join(","))}&limit=${ids.length}`, {
        cache: "no-store",
      })
        .then((r) => (r.ok ? (r.json() as Promise<{ hits?: SearchProductHit[] }>) : null))
        .catch(() => null),
    ]).then(([Comp, data]) => {
      if (!active || !data?.hits?.length) return
      const byId = new Map(data.hits.map((h) => [h.id, h]))
      const ordered = ids
        .map((id) => byId.get(id))
        .filter((h): h is SearchProductHit => Boolean(h))
      if (ordered.length > 0) {
        setItems(ordered)
        setGridComp(() => Comp)
      }
    })
    return () => {
      active = false
    }
  }, [])

  if (!GridComp || items.length === 0) return null
  return (
    <GridComp
      items={items}
      freeShippingThreshold={freeShippingThreshold}
      personalisedTypes={personalisedTypes}
    />
  )
}
