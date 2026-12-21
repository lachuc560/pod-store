"use client"

import { useEffect, useState, type ComponentType } from "react"
import type { SearchProductHit } from "@/lib/search"
import type { RecentlyViewedGridProps } from "./RecentlyViewedGrid"

const KEY = "pod_store_recently_viewed"

export function recordRecentlyViewedId(productId: string): string[] {
  if (typeof window === "undefined" || !productId) return []
  try {
    const raw = window.localStorage.getItem(KEY)
    const prev = raw ? (JSON.parse(raw) as unknown) : []
    const list = Array.isArray(prev)
      ? prev.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      : []
    const next = [productId, ...list.filter((id) => id !== productId)].slice(0, 12)
    window.localStorage.setItem(KEY, JSON.stringify(next))
    return next
  } catch {
    return []
  }
}

export function RecentlyViewedSection({
  currentProductId,
  freeShippingThreshold = null,
  personalisedTypes,
}: {
  currentProductId: string
  freeShippingThreshold?: number | null
  personalisedTypes: Record<string, boolean>
}) {
  const [items, setItems] = useState<SearchProductHit[]>([])
  const [GridComp, setGridComp] = useState<ComponentType<RecentlyViewedGridProps> | null>(null)

  useEffect(() => {
    const otherIds = recordRecentlyViewedId(currentProductId)
      .filter((id) => id !== currentProductId)
      .slice(0, 5)
    if (!otherIds.length) return
    let active = true
    void Promise.all([
      import("./RecentlyViewedGrid").then((m) => m.RecentlyViewedGrid),
      fetch(`/api/search?ids=${encodeURIComponent(otherIds.join(","))}&limit=${otherIds.length}`, {
        cache: "no-store",
      })
        .then((r) => (r.ok ? (r.json() as Promise<{ hits?: SearchProductHit[] }>) : null))
        .catch(() => null),
    ]).then(([Comp, data]) => {
      if (!active || !data?.hits?.length) return
      const byId = new Map(data.hits.map((h) => [h.id, h]))
      const ordered = otherIds.map((id) => byId.get(id)).filter((h): h is SearchProductHit => Boolean(h))
      if (ordered.length) {
        setItems(ordered)
        setGridComp(() => Comp)
      }
    })
    return () => {
      active = false
    }
  }, [currentProductId])

  if (!GridComp || !items.length) return null
  return (
    <GridComp
      items={items}
      freeShippingThreshold={freeShippingThreshold}
      personalisedTypes={personalisedTypes}
    />
  )
}
