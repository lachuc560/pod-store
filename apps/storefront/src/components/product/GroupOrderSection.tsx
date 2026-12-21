"use client"

import { MAX_CART_BATCH_LINES, MAX_LINE_QUANTITY } from "@pod-store/personalizer"
import { Minus, Plus, Trash2 } from "lucide-react"
import { useRef, type Dispatch, type SetStateAction } from "react"
import { formatPriceUsd } from "@/lib/format"
import type { ProductDetailVariant } from "@/lib/product"
import { Button } from "@/ui/Button"
import { IconButton } from "@/ui/IconButton"
import { Listbox } from "@/ui/Listbox"
import styles from "./GroupOrderSection.module.css"

export interface GroupOrderRow {
  rowId: string
  options: Record<string, string>
  quantity: number
}

export interface GroupOrderSectionProps {
  optionAxes: Array<{ name: string; values: string[] }>
  selectedOptions: Record<string, string>
  rows: GroupOrderRow[]
  onRowsChange: Dispatch<SetStateAction<GroupOrderRow[]>>
  findVariant: (options: Record<string, string>) => ProductDetailVariant | null
}

export function GroupOrderSection({
  optionAxes,
  selectedOptions,
  rows,
  onRowsChange,
  findVariant,
}: GroupOrderSectionProps) {
  const rowSeq = useRef(0)
  const extraQty = rows.reduce((sum, r) => sum + r.quantity, 0)

  function onAddRow() {
    if (rows.length >= MAX_CART_BATCH_LINES - 1) return
    rowSeq.current += 1
    const nextOptions: Record<string, string> = { ...selectedOptions }
    const sizeAxis = optionAxes.find((a) => a.name.toLowerCase() === "size")
    if (sizeAxis && sizeAxis.values.length > 1) {
      const usedSizes = new Set([
        selectedOptions[sizeAxis.name],
        ...rows.map((r) => r.options[sizeAxis.name]),
      ])
      const unused = sizeAxis.values.find((val) => !usedSizes.has(val))
      if (unused) nextOptions[sizeAxis.name] = unused
    }
    onRowsChange((prev) => [
      ...prev,
      { rowId: `grp-${rowSeq.current}`, options: nextOptions, quantity: 1 },
    ])
  }

  function onUpdateRow(rowId: string, patch: Partial<GroupOrderRow>) {
    onRowsChange((prev) => prev.map((r) => (r.rowId === rowId ? { ...r, ...patch } : r)))
  }

  function onRemoveRow(rowId: string) {
    onRowsChange((prev) => prev.filter((r) => r.rowId !== rowId))
  }

  return (
    <section className={styles.box} aria-label="Group order sizes" data-testid="group-order-section">
      <div className={styles.head}>
        <h2 className={styles.title}>Ordering for a group?</h2>
        <p className={styles.hint}>
          Add extra sizes and colors of this design and put them all in your cart at once.
        </p>
      </div>

      {rows.length > 0 && (
        <div className={styles.rows}>
          {rows.map((row, index) => {
            const matched = findVariant(row.options)
            const available = Boolean(matched?.available && matched.price !== null)
            return (
              <div
                key={row.rowId}
                className={styles.row}
                data-testid="group-order-row"
                data-row-index={index}
              >
                {optionAxes.map((axis) => (
                  <Listbox
                    key={axis.name}
                    label={`${axis.name} (extra item ${index + 1})`}
                    size="sm"
                    fullWidth
                    value={row.options[axis.name] || axis.values[0] || ""}
                    options={axis.values.map((v) => ({ value: v, label: v }))}
                    onChange={(nextVal) =>
                      onUpdateRow(row.rowId, {
                        options: { ...row.options, [axis.name]: nextVal },
                      })
                    }
                    testId={`group-row-${index}-${axis.name.toLowerCase()}`}
                  />
                ))}

                <div className={styles.qtyGroup}>
                  <span className={styles.qtyLabel}>Qty</span>
                  <div
                    className={styles.stepper}
                    role="group"
                    aria-label={`Quantity for extra item ${index + 1}`}
                  >
                    <button
                      type="button"
                      className={styles.stepBtn}
                      aria-label={`Decrease quantity for extra item ${index + 1}`}
                      disabled={row.quantity <= 1}
                      onClick={() => onUpdateRow(row.rowId, { quantity: row.quantity - 1 })}
                    >
                      <Minus size={14} aria-hidden="true" />
                    </button>
                    <span className={styles.qtyVal}>{row.quantity}</span>
                    <button
                      type="button"
                      className={styles.stepBtn}
                      aria-label={`Increase quantity for extra item ${index + 1}`}
                      disabled={row.quantity >= MAX_LINE_QUANTITY}
                      onClick={() => onUpdateRow(row.rowId, { quantity: row.quantity + 1 })}
                    >
                      <Plus size={14} aria-hidden="true" />
                    </button>
                  </div>
                </div>

                <div className={styles.rowMeta}>
                  {available && matched && matched.price !== null ? (
                    <span className={styles.rowPrice}>
                      {formatPriceUsd(matched.price * row.quantity)}
                    </span>
                  ) : (
                    <p className={styles.unavailableNote}>Sold out</p>
                  )}
                  <IconButton
                    label={`Remove extra item ${index + 1}`}
                    variant="ghost"
                    onClick={() => onRemoveRow(row.rowId)}
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </IconButton>
                </div>
              </div>
            )
          })}
        </div>
      )}

      <div className={styles.actions}>
        <Button
          variant="secondary"
          size="md"
          iconLeft={<Plus size={16} aria-hidden="true" />}
          onClick={onAddRow}
          disabled={rows.length >= MAX_CART_BATCH_LINES - 1}
          data-testid="group-order-add-row"
        >
          Add another size
        </Button>
        {rows.length > 0 && (
          <p className={styles.summary}>
            +{extraQty} extra {extraQty === 1 ? "item" : "items"} in this group order
          </p>
        )}
      </div>
    </section>
  )
}
