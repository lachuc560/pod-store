"use client"

import { X } from "lucide-react"
import { useEffect, useId, useState } from "react"
import type { ProductSizeChart } from "@/lib/product"
import { IconButton } from "@/ui/IconButton"
import styles from "./SizeChartDialog.module.css"

export interface SizeChartDialogProps {
  open: boolean
  onClose: () => void
  productName: string
  chart: ProductSizeChart
}

function columnKey(col: string): string {
  return col.toLowerCase().replace(/\s+/g, "_")
}

export function formatMeasurementCell(
  raw: string | number | undefined,
  sourceUnit: string,
  displayUnit: "in" | "cm",
  isFirstColumn: boolean
): string {
  if (raw === undefined || raw === null) return ""
  if (isFirstColumn) return String(raw)
  const num = typeof raw === "number" ? raw : Number(raw)
  if (!Number.isFinite(num)) return String(raw)
  const src = sourceUnit.toLowerCase() === "cm" ? "cm" : "in"
  if (src === displayUnit) {
    return Number.isInteger(num) ? String(num) : num.toFixed(1)
  }
  const converted = displayUnit === "cm" ? num * 2.54 : num / 2.54
  return converted.toFixed(1)
}

export function SizeChartDialog({
  open,
  onClose,
  productName,
  chart,
}: SizeChartDialogProps) {
  const titleId = useId()
  const [unit, setUnit] = useState<"in" | "cm">(() =>
    chart.unit.toLowerCase() === "cm" ? "cm" : "in"
  )

  useEffect(() => {
    if (!open) return
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [open, onClose])

  if (!open) return null

  return (
    <div
      className={styles.backdrop}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={styles.dialog}
        data-testid="size-chart-dialog"
      >
        <div className={styles.head}>
          <h2 id={titleId} className={styles.title}>
            Size guide: {productName}
          </h2>
          <IconButton label="Close size guide" variant="ghost" onClick={onClose}>
            <X size={20} aria-hidden="true" />
          </IconButton>
        </div>

        <div className={styles.body}>
          <div className={styles.unitBar}>
            <p className={styles.unit}>
              Measurements in {unit === "in" ? "inches (in)" : "centimetres (cm)"}. Garment
              measurements may vary by up to {unit === "in" ? "0.5 in" : "1.3 cm"}.
            </p>
            <div className={styles.unitToggle} role="group" aria-label="Measurement units">
              <button
                type="button"
                className={[styles.unitBtn, unit === "in" ? styles.unitBtnActive : ""]
                  .filter(Boolean)
                  .join(" ")}
                aria-pressed={unit === "in"}
                onClick={() => setUnit("in")}
                data-testid="size-unit-in"
              >
                Inches
              </button>
              <button
                type="button"
                className={[styles.unitBtn, unit === "cm" ? styles.unitBtnActive : ""]
                  .filter(Boolean)
                  .join(" ")}
                aria-pressed={unit === "cm"}
                onClick={() => setUnit("cm")}
                data-testid="size-unit-cm"
              >
                Centimetres
              </button>
            </div>
          </div>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  {chart.columns.map((col, idx) => (
                    <th key={col} scope="col">
                      {idx === 0 ? col : `${col} (${unit})`}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {chart.rows.map((row, idx) => (
                  <tr key={String(row.size ?? idx)}>
                    {chart.columns.map((col, colIdx) => (
                      <td key={col}>
                        {formatMeasurementCell(
                          row[columnKey(col)],
                          chart.unit,
                          unit,
                          colIdx === 0
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  )
}
