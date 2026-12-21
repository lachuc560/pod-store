"use client"

import { useRef, type CSSProperties, type KeyboardEvent } from "react"
import styles from "./ColourSwatchGroup.module.css"

export interface ColourSwatchGroupProps {
  axisName: string
  values: readonly string[]
  fills: Map<string, string>
  selected: string
  isAvailable: (value: string) => boolean
  priceLabelFor?: (value: string) => string | null
  onSelect: (value: string) => void
}

/**
 * Colour picker drawn as swatch circles with the colour name under each one.
 * WAI-ARIA radio group: one tab stop (the checked swatch), arrow keys move and select,
 * Home and End jump to the first and last available colour. Sold-out colours stay visible
 * but disabled and are skipped by the arrow keys.
 */
export function ColourSwatchGroup({
  axisName,
  values,
  fills,
  selected,
  isAvailable,
  priceLabelFor,
  onSelect,
}: ColourSwatchGroupProps) {
  const refs = useRef<Array<HTMLButtonElement | null>>([])
  const selectedIdx = values.indexOf(selected)
  const firstAvailable = values.findIndex((v) => isAvailable(v))
  const tabStop = selectedIdx >= 0 && isAvailable(values[selectedIdx]) ? selectedIdx : firstAvailable

  function moveTo(start: number, step: 1 | -1) {
    const n = values.length
    for (let i = 1; i <= n; i += 1) {
      const idx = (start + step * i + n * n) % n
      if (isAvailable(values[idx])) {
        onSelect(values[idx])
        refs.current[idx]?.focus()
        return
      }
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>, idx: number) {
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault()
      moveTo(idx, 1)
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault()
      moveTo(idx, -1)
    } else if (e.key === "Home") {
      e.preventDefault()
      moveTo(values.length - 1, 1)
    } else if (e.key === "End") {
      e.preventDefault()
      moveTo(0, -1)
    }
  }

  return (
    <div className={styles.group} role="radiogroup" aria-label={axisName} data-testid="colour-swatches">
      {values.map((val, idx) => {
        const checked = val === selected
        const available = isAvailable(val)
        const price = priceLabelFor?.(val) ?? null
        return (
          <button
            key={val}
            ref={(el) => {
              refs.current[idx] = el
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={[val, price, available ? null : "sold out"].filter(Boolean).join(", ")}
            disabled={!available}
            tabIndex={idx === tabStop ? 0 : -1}
            className={styles.option}
            data-selected={checked ? "true" : undefined}
            data-testid="colour-swatch"
            onClick={() => onSelect(val)}
            onKeyDown={(e) => onKeyDown(e, idx)}
          >
            <span
              className={styles.dot}
              style={{ "--swatch-fill": fills.get(val) } as CSSProperties}
              aria-hidden="true"
            />
            <span className={styles.name} aria-hidden="true">
              {val}
            </span>
            {price && (
              <span className={styles.price} aria-hidden="true" data-testid="option-price">
                {price}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}
