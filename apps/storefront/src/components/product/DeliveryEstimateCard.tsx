"use client"

import {
  formatDateRange,
  formatIsoShortDate,
  formatPriceUsd,
  formatShipFrom,
} from "@/lib/format"
import { formatNextHolidayCutoff } from "@/lib/holiday"
import type { DeliveryMethodEstimate, ProductDeliveryEstimate } from "@/lib/product"
import styles from "./DeliveryEstimateCard.module.css"

const COUNTRY_NAMES: Record<string, string> = {
  US: "United States",
  CA: "Canada",
  GB: "United Kingdom",
  AU: "Australia",
}

export interface DeliveryEstimateCardProps {
  estimate: ProductDeliveryEstimate | null
  selectedMethodCode?: "standard" | "premium"
  onSelectMethod?: (code: "standard" | "premium") => void
  returnsEligibilityLine?: string | null
  onTimeShare?: number | null
}

export function DeliveryEstimateCard({
  estimate,
  selectedMethodCode = "standard",
  onSelectMethod,
  returnsEligibilityLine = null,
  onTimeShare = null,
}: DeliveryEstimateCardProps) {
  if (!estimate) {
    return (
      <section className={styles.card} aria-label="Estimated delivery" data-testid="delivery-estimate">
        <p className={styles.unavailable} data-testid="delivery-confirmed-checkout">
          Delivery time is confirmed at checkout.
        </p>
      </section>
    )
  }

  const countryName = COUNTRY_NAMES[estimate.country.toUpperCase()] || estimate.country
  const options: DeliveryMethodEstimate[] =
    estimate.options?.length
      ? estimate.options
      : [
          {
            code: "standard",
            name: "Standard Shipping",
            description: "Printed to order and shipped with tracking.",
            price: estimate.shipping_rate?.standard ?? 0,
            currency: estimate.shipping_rate?.currency ?? "USD",
            transit_days: estimate.transit_days,
            production_dates: estimate.production_dates,
            shipped_dates: estimate.shipped_dates,
            arrival_dates: estimate.arrival_dates,
            placeholder: estimate.placeholder,
          },
        ]

  const activeOpt = options.find((o) => o.code === selectedMethodCode) || options[0]
  const shippingPriceText =
    activeOpt.price > 0
      ? `${activeOpt.code === "premium" ? "Premium shipping" : "Standard shipping"} ${formatPriceUsd(activeOpt.price)}`
      : "Shipping calculated at checkout"

  const showReliability =
    typeof onTimeShare === "number" && Number.isFinite(onTimeShare) && onTimeShare > 0 && onTimeShare <= 100

  return (
    <section className={styles.card} aria-label="Estimated delivery" data-testid="delivery-estimate">
      <div className={styles.deliverToRow} data-testid="deliver-to-country">
        <span>
          Deliver to <strong>{countryName}</strong>
        </span>
      </div>

      <div className={styles.summaryLine} data-testid="delivery-summary-line">
        <p className={styles.leadText}>
          <strong className={styles.arrivalStrong}>
            Arrives {formatDateRange(activeOpt.arrival_dates.start, activeOpt.arrival_dates.end)}
          </strong>
          <span className={styles.sep} aria-hidden="true"> | </span>
          <span>{formatShipFrom(estimate.ship_from)}</span>
          <span className={styles.sep} aria-hidden="true"> | </span>
          <span data-testid="delivery-shipping-price">{shippingPriceText}</span>
        </p>
      </div>

      {options.length > 1 && (
        <div
          className={styles.methodList}
          role="radiogroup"
          aria-label="Shipping method"
          data-testid="delivery-method-picker"
        >
          {options.map((opt) => {
            const isSelected = opt.code === activeOpt.code
            const code = opt.code === "premium" ? "premium" : "standard"
            return (
              <button
                key={opt.code}
                type="button"
                role="radio"
                aria-checked={isSelected}
                className={isSelected ? `${styles.methodBtn} ${styles.methodBtnActive}` : styles.methodBtn}
                onClick={() => onSelectMethod?.(code)}
                data-testid={`delivery-option-${opt.code}`}
              >
                <span className={styles.methodHead}>
                  <span className={styles.methodName}>{opt.name}</span>
                  <span className={styles.methodPrice}>{formatPriceUsd(opt.price)}</span>
                </span>
                <span className={styles.methodWindow}>
                  Est. {formatDateRange(opt.arrival_dates.start, opt.arrival_dates.end)}
                </span>
              </button>
            )
          })}
        </div>
      )}

      <div className={styles.timelineWrap} data-testid="delivery-details-disclosure">
        <ol className={styles.timeline} aria-label="Order delivery timeline">
          <li className={styles.step}>
            <span className={styles.stepLabel}>Production</span>
            <span className={styles.stepDates} data-testid="timeline-production">
              {formatIsoShortDate(activeOpt.production_dates.start)}
            </span>
          </li>
          <li className={styles.step}>
            <span className={styles.stepLabel}>Shipping</span>
            <span className={styles.stepDates} data-testid="timeline-shipping">
              {formatDateRange(activeOpt.shipped_dates.start, activeOpt.shipped_dates.end)}
            </span>
          </li>
          <li className={styles.step}>
            <span className={styles.stepLabel}>Estimated delivery</span>
            <span className={styles.stepDates} data-testid="timeline-arrival">
              {formatDateRange(activeOpt.arrival_dates.start, activeOpt.arrival_dates.end)}
            </span>
          </li>
        </ol>
      </div>

      {estimate.next_holiday && (
        <p className={styles.holiday} data-testid="holiday-order-by">
          {formatNextHolidayCutoff(estimate.next_holiday)}
        </p>
      )}

      {showReliability && (
        <p className={styles.reliabilityLine} data-testid="delivery-reliability">
          {Math.round(onTimeShare)}% of measured orders delivered within the estimated window.
        </p>
      )}

      {returnsEligibilityLine && (
        <p className={styles.returnsEligibility} data-testid="delivery-returns-eligibility">
          {returnsEligibilityLine}
        </p>
      )}
    </section>
  )
}
