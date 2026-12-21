"use client"

import { Check } from "lucide-react"
import {
  formatFacetGroupName,
  formatFacetLabel,
  type ListingFilterState,
  type MultiFilterKey,
  PRICE_OPTIONS,
} from "@/lib/filters"
import styles from "./FilterPanel.module.css"

const FACET_MAPPING: Array<{ filterKey: MultiFilterKey; apiKey: string }> = [
  { filterKey: "type", apiKey: "product_type" },
  { filterKey: "recipient", apiKey: "recipient" },
  { filterKey: "occasion", apiKey: "occasion" },
  { filterKey: "interest", apiKey: "interest" },
  { filterKey: "style", apiKey: "style" },
  { filterKey: "colour", apiKey: "colours" },
  { filterKey: "ship_from", apiKey: "ship_from" },
]

export interface FilterPanelProps {
  facets: Record<string, Record<string, number>>
  filters: ListingFilterState
  lockedKeys?: MultiFilterKey[]
  onToggleMulti: (key: MultiFilterKey, value: string) => void
  onSelectPrice: (price: string) => void
}

export function FilterPanel({
  facets,
  filters,
  lockedKeys = [],
  onToggleMulti,
  onSelectPrice,
}: FilterPanelProps) {
  const locked = new Set(lockedKeys)

  const groups = FACET_MAPPING.filter(({ filterKey }) => !locked.has(filterKey))
    .map(({ filterKey, apiKey }) => {
      const counts = facets[apiKey] || {}
      const selected = filters[filterKey]
      const keys = new Set<string>([...Object.keys(counts), ...selected])
      const options = [...keys]
        .map((val) => ({ value: val, count: counts[val] ?? 0 }))
        .filter((o) => o.count > 0 || selected.includes(o.value))
        .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))

      return { filterKey, options }
    })
    .filter((group) => group.options.length > 0)

  return (
    <div className={styles.panel}>
      {groups.map(({ filterKey, options }) => (
        <section key={filterKey} className={styles.group} aria-label={formatFacetGroupName(filterKey)}>
          <h3 className={styles.groupTitle}>{formatFacetGroupName(filterKey)}</h3>
          <ul className={styles.optionList}>
            {options.map((opt) => {
              const isSelected = filters[filterKey].includes(opt.value)
              return (
                <li key={opt.value}>
                  <button
                    type="button"
                    className={[styles.optionBtn, isSelected ? styles.optionSelected : ""]
                      .filter(Boolean)
                      .join(" ")}
                    aria-pressed={isSelected}
                    data-filter-key={filterKey}
                    data-filter-value={opt.value}
                    onClick={() => onToggleMulti(filterKey, opt.value)}
                  >
                    <span className={styles.optionLeft}>
                      <span
                        className={[styles.checkbox, isSelected ? styles.checkboxChecked : ""]
                          .filter(Boolean)
                          .join(" ")}
                        aria-hidden="true"
                      >
                        {isSelected && <Check size={12} />}
                      </span>
                      <span className={styles.optionLabel}>{formatFacetLabel(opt.value)}</span>
                    </span>
                    <span className={styles.count}>({opt.count})</span>
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      ))}

      <section className={styles.group} aria-label="Price">
        <h3 className={styles.groupTitle}>Price</h3>
        <ul className={styles.optionList}>
          {PRICE_OPTIONS.map((opt) => {
            const isSelected = filters.price === opt.value
            return (
              <li key={opt.value}>
                <button
                  type="button"
                  className={[styles.optionBtn, isSelected ? styles.optionSelected : ""]
                    .filter(Boolean)
                    .join(" ")}
                  aria-pressed={isSelected}
                  data-filter-key="price"
                  data-filter-value={opt.value}
                  onClick={() => onSelectPrice(isSelected ? "" : opt.value)}
                >
                  <span className={styles.optionLeft}>
                    <span
                      className={[styles.checkbox, isSelected ? styles.checkboxChecked : ""]
                        .filter(Boolean)
                        .join(" ")}
                      aria-hidden="true"
                    >
                      {isSelected && <Check size={12} />}
                    </span>
                    <span className={styles.optionLabel}>{opt.label}</span>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      </section>
    </div>
  )
}
