import {
  calculateSavingsAmount,
  calculateSavingsPercent,
  formatPriceUsd,
} from "@/lib/format"
import styles from "./Price.module.css"

export interface PriceProps {
  price: number
  compareAt?: number | null
  freeShippingThreshold?: number | null
  size?: "sm" | "md" | "lg"
  hidePercent?: boolean
  className?: string
}

export function Price({
  price,
  compareAt,
  freeShippingThreshold = null,
  size = "md",
  hidePercent = false,
  className,
}: PriceProps) {
  const savingsPct = calculateSavingsPercent(price, compareAt)
  const savingsAmt = calculateSavingsAmount(price, compareAt)
  const qualifiesFreeShipping =
    typeof freeShippingThreshold === "number" &&
    Number.isFinite(freeShippingThreshold) &&
    freeShippingThreshold > 0 &&
    price >= freeShippingThreshold

  return (
    <span className={[styles.priceRow, styles[size], className || ""].filter(Boolean).join(" ")}>
      <span className={styles.current}>{formatPriceUsd(price)}</span>
      {savingsPct !== null && savingsAmt !== null && typeof compareAt === "number" && (
        <>
          <span className={styles.compareAt}>{formatPriceUsd(compareAt)}</span>
          {!hidePercent && (
            <span className={styles.savings} data-testid="price-savings">
              -{savingsPct}%
            </span>
          )}
          <span className={styles.savingsAmount} data-testid="price-save-amount">
            Save {formatPriceUsd(savingsAmt)}
          </span>
        </>
      )}
      {qualifiesFreeShipping && (
        <span className={styles.freeShipping} data-testid="free-shipping-chip">
          Free shipping
        </span>
      )}
    </span>
  )
}
