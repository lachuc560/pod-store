"use client"

import { useEffect, useState, type ComponentType } from "react"
import type { ActiveRegionSelection, StoreRegionOption } from "@/lib/regions"
import type { RegionSelectorProps } from "./RegionSelector"

export function RegionDisplay({
  regions,
  activeRegion,
  variant,
  plainClassName,
}: {
  regions: StoreRegionOption[]
  activeRegion: ActiveRegionSelection
  variant: "strip" | "footer"
  plainClassName?: string
}) {
  const [SelectorComp, setSelectorComp] = useState<ComponentType<RegionSelectorProps> | null>(null)

  useEffect(() => {
    if (regions.length <= 1) return
    let active = true
    void import("./RegionSelector").then((m) => {
      if (active) setSelectorComp(() => m.RegionSelector)
    })
    return () => {
      active = false
    }
  }, [regions.length])

  if (regions.length > 1 && SelectorComp) {
    return <SelectorComp regions={regions} activeRegion={activeRegion} variant={variant} />
  }

  return (
    <span className={plainClassName} data-testid={`region-display-${variant}`}>
      {activeRegion.label}
    </span>
  )
}
