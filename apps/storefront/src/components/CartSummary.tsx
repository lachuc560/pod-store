"use client"

import type { EnrichedCart } from "@/lib/cart-server"
import { formatPriceUsd } from "@/lib/filters"
import {
  computeFreeShippingProgress,
  formatFreeShippingBannerMessage,
} from "@/lib/free-shipping"
import styles from "./CartSummary.module.css"

export interface CartSummaryProps {
  cart: EnrichedCart
}

export function CartSummary({ cart }: CartSummaryProps) {
  const fs = cart.free_shipping_threshold
  // A cart payload from before this field existed has no discount_total or promo_codes.
  const discount =
    typeof cart.discount_total === "number" && cart.discount_total > 0 ? cart.discount_total : 0
  const progress = fs
    ? computeFreeShippingProgress({
        subtotal: cart.subtotal,
        discountTotal: discount,
        thresholdAmount: fs.amount,
        currency: fs.currency,
      })
    : null
  const pct = progress?.percent ?? 0
  const codes = Array.isArray(cart.promo_codes) ? cart.promo_codes.join(", ") : ""

  return (
    <div className={styles.summary} data-testid="cart-summary">
      {progress && (
        <div className={styles.progressBox} data-testid="free-shipping-progress">
          <p className={styles.progressText}>
            {formatFreeShippingBannerMessage(progress)}
          </p>
          <div
            className={styles.progressTrack}
            role="progressbar"
            aria-label="Free shipping progress"
            aria-valuenow={pct}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div className={styles.progressFill} style={{ width: `${pct}%` }} />
          </div>
        </div>
      )}

      <dl className={styles.rows}>
        <div className={styles.row}>
          <dt>Subtotal</dt>
          <dd data-testid="cart-subtotal">{formatPriceUsd(cart.subtotal)}</dd>
        </div>
        {discount > 0 && (
          <div className={styles.row}>
            <dt>{codes ? `Discount (${codes})` : "Discount"}</dt>
            <dd data-testid="cart-discount">-{formatPriceUsd(discount)}</dd>
          </div>
        )}
        <div className={styles.row}>
          <dt>Estimated shipping ({cart.country})</dt>
          <dd data-testid="cart-shipping">
            {cart.shipping_estimate === null
              ? "Calculated at checkout"
              : cart.shipping_estimate === 0
                ? "Free"
                : formatPriceUsd(cart.shipping_estimate)}
          </dd>
        </div>
        <div className={[styles.row, styles.totalRow].join(" ")}>
          <dt>Estimated total</dt>
          <dd data-testid="cart-total">{formatPriceUsd(cart.total_estimate)}</dd>
        </div>
      </dl>

      <p className={styles.note}>
        Taxes and final shipping options are confirmed at checkout.
      </p>
    </div>
  )
}
