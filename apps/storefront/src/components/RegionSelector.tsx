"use client"

import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react"
import type { ActiveRegionSelection, StoreRegionOption } from "@/lib/regions"
import styles from "./RegionSelector.module.css"

export interface RegionSelectorProps {
  regions: StoreRegionOption[]
  activeRegion: ActiveRegionSelection
  variant: "strip" | "footer"
}

export function RegionSelector({ regions, activeRegion, variant }: RegionSelectorProps) {
  const [selectedId, setSelectedId] = useState(
    activeRegion.regionId || regions[0]?.id || "default-us"
  )
  const [open, setOpen] = useState(false)
  const [activeIdx, setActiveIdx] = useState(0)
  const [updating, setUpdating] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const listId = useId()

  useEffect(() => {
    if (!open) return
    function onDocMouseDown(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener("mousedown", onDocMouseDown)
    return () => document.removeEventListener("mousedown", onDocMouseDown)
  }, [open])

  // With only one configured region, render plain text rather than an interactive control.
  if (regions.length <= 1) {
    return (
      <span
        className={variant === "strip" ? styles.plainStrip : styles.plainFooter}
        data-testid={`region-display-${variant}`}
      >
        {activeRegion.label}
      </span>
    )
  }

  const current = regions.find((r) => r.id === selectedId) || regions[0]

  async function selectRegion(match: StoreRegionOption) {
    setOpen(false)
    if (match.id === selectedId || updating) return
    setSelectedId(match.id)
    setUpdating(true)
    try {
      await fetch("/api/region", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          region_id: match.id,
          country_code: match.country_code,
        }),
      })
      window.location.reload()
    } finally {
      setUpdating(false)
    }
  }

  function handleKeyDown(e: ReactKeyboardEvent<HTMLButtonElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault()
      if (!open) {
        setOpen(true)
        setActiveIdx(Math.max(0, regions.findIndex((r) => r.id === selectedId)))
      } else {
        setActiveIdx((i) => (i + 1) % regions.length)
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      if (!open) {
        setOpen(true)
        setActiveIdx(Math.max(0, regions.findIndex((r) => r.id === selectedId)))
      } else {
        setActiveIdx((i) => (i - 1 + regions.length) % regions.length)
      }
    } else if (e.key === "Home" && open) {
      e.preventDefault()
      setActiveIdx(0)
    } else if (e.key === "End" && open) {
      e.preventDefault()
      setActiveIdx(regions.length - 1)
    } else if (e.key === "Escape" && open) {
      e.preventDefault()
      setOpen(false)
    } else if ((e.key === "Enter" || e.key === " ") && open) {
      e.preventDefault()
      const choice = regions[activeIdx]
      if (choice) void selectRegion(choice)
    }
  }

  return (
    <div
      ref={wrapRef}
      className={styles.controlWrap}
      data-testid={`region-selector-${variant}`}
    >
      <button
        type="button"
        role="combobox"
        aria-label="Country and currency"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        disabled={updating}
        className={styles.trigger}
        onClick={() => {
          setActiveIdx(Math.max(0, regions.findIndex((r) => r.id === selectedId)))
          setOpen((v) => !v)
        }}
        onKeyDown={handleKeyDown}
        data-testid={`region-listbox-${variant}`}
      >
        <span>{current.label}</span>
        <svg
          width={14}
          height={14}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>

      {open && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Country and currency"
          className={`${styles.menu} ${variant === "strip" ? styles.menuRight : ""}`}
        >
          {regions.map((region, idx) => {
            const isSelected = region.id === selectedId
            const isActive = idx === activeIdx
            return (
              <li
                key={region.id}
                role="option"
                aria-selected={isSelected}
                className={[
                  styles.option,
                  isActive ? styles.optionActive : "",
                  isSelected ? styles.optionSelected : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => void selectRegion(region)}
              >
                {region.label}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
