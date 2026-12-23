"use client"

import { formatMoney } from "@pod-store/personalizer"
import { ChevronDown, ChevronUp, Tag, X } from "lucide-react"
import { useId, useState, type FormEvent } from "react"
import type { EnrichedCart } from "@/lib/cart-server"
import type { CheckoutSession } from "@/lib/checkout-server"
import {
  computeFreeShippingProgress,
  formatFreeShippingBannerMessage,
} from "@/lib/free-shipping"
import { Button } from "@/ui/Button"
import { StoreImage } from "@/ui/StoreImage"
import { computeCheckoutDisplayTotals, findStandardShippingAmount } from "./checkout-totals"
import styles from "./page.module.css"

interface CheckoutSummaryProps {
  cart: EnrichedCart
  session: CheckoutSession
  onSessionUpdate: (next: CheckoutSession) => void
  mode: "mobile" | "desktop"
}

export function CheckoutSummary({
  cart,
  session,
  onSessionUpdate,
  mode,
}: CheckoutSummaryProps) {
  const [expanded, setExpanded] = useState(false)
  const [promoCode, setPromoCode] = useState("")
  const [promoBusy, setPromoBusy] = useState(false)
  const [promoError, setPromoError] = useState<string | null>(null)
  const inputId = useId()
  const panelId = useId()

  const currency = session.currency || cart.currency || "USD"
  const { subtotal, discount_total, tax_total } = session.totals
  const display = computeCheckoutDisplayTotals({
    totals: session.totals,
    shippingSelected: Boolean(session.selected_shipping_option_id),
    cartShippingEstimate: cart.shipping_estimate,
    standardOptionAmount: findStandardShippingAmount(session.shipping_options),
  })
  const total = display.total
  const freeShippingThreshold =
    session.site_statements?.free_shipping_threshold ?? cart.free_shipping_threshold ?? null
  const freeShippingProgress = freeShippingThreshold
    ? computeFreeShippingProgress({
        subtotal,
        discountTotal: discount_total,
        thresholdAmount: freeShippingThreshold.amount,
        currency: freeShippingThreshold.currency || currency,
      })
    : null

  async function handleApplyPromo(e: FormEvent) {
    e.preventDefault()
    const clean = promoCode.trim().toUpperCase()
    if (!clean) {
      setPromoError("Enter a discount code.")
      return
    }
    setPromoBusy(true)
    setPromoError(null)
    try {
      const res = await fetch("/api/checkout/promotions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: clean, action: "add" }),
      })
      const json = (await res.json().catch(() => ({}))) as {
        checkout?: CheckoutSession
        error?: string
      }
      if (!res.ok || !json.checkout) {
        setPromoError(json.error || `Discount code "${clean}" is not valid.`)
        return
      }
      setPromoCode("")
      onSessionUpdate(json.checkout)
    } catch {
      setPromoError("Could not verify that discount code right now. Please try again.")
    } finally {
      setPromoBusy(false)
    }
  }

  async function handleRemovePromo(code: string) {
    setPromoBusy(true)
    setPromoError(null)
    try {
      const res = await fetch("/api/checkout/promotions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, action: "remove" }),
      })
      const json = (await res.json().catch(() => ({}))) as {
        checkout?: CheckoutSession
        error?: string
      }
      if (res.ok && json.checkout) {
        onSessionUpdate(json.checkout)
      }
    } finally {
      setPromoBusy(false)
    }
  }

  const content = (
    <div className={styles.summaryBody} data-testid={`checkout-summary-body-${mode}`}>
      <ul className={styles.summaryItems}>
        {cart.items.map((item) => (
          <li key={item.id} className={styles.summaryItem} data-testid="checkout-summary-item">
            <div className={styles.summaryMedia}>
              {item.preview_svg ? (
                <div
                  className={styles.summaryPreviewSvg}
                  data-testid="checkout-item-preview"
                  aria-label={`${item.title} personalized preview`}
                  dangerouslySetInnerHTML={{ __html: item.preview_svg }}
                />
              ) : item.thumbnail ? (
                <StoreImage
                  src={item.thumbnail}
                  alt={item.title}
                  width={72}
                  height={72}
                  className={styles.summaryThumb}
                />
              ) : (
                <div className={styles.summaryThumbFallback} aria-hidden="true">
                  Item
                </div>
              )}
              <span className={styles.qtyBadge} title={`Quantity ${item.quantity}`}>
                <span className="sr-only">Quantity </span>
                {item.quantity}
              </span>
            </div>

            <div className={styles.summaryItemInfo}>
              <p className={styles.summaryItemTitle}>{item.title}</p>
              {item.variant_title && (
                <p className={styles.summaryItemVariant}>{item.variant_title}</p>
              )}
              {item.answers.length > 0 && (
                <dl className={styles.summaryAnswers}>
                  {item.answers.map((ans) => (
                    <div key={`${item.id}-${ans.fieldId}`} className={styles.summaryAnswerRow}>
                      <dt>{ans.label}:</dt>
                      <dd>{ans.value}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>

            <div className={styles.summaryItemPrice} data-testid="checkout-summary-item-price">
              {formatMoney(item.line_total, currency)}
            </div>
          </li>
        ))}
      </ul>

      <form onSubmit={handleApplyPromo} className={styles.promoForm} noValidate>
        <label htmlFor={inputId} className={styles.promoLabel}>
          Discount code
        </label>
        <div className={styles.promoRow}>
          <input
            id={inputId}
            type="text"
            value={promoCode}
            onChange={(e) => {
              setPromoCode(e.target.value)
              if (promoError) setPromoError(null)
            }}
            placeholder="Enter code"
            autoComplete="off"
            aria-invalid={promoError ? "true" : undefined}
            aria-describedby={promoError ? `${inputId}-err` : undefined}
            className={`${styles.input} ${promoError ? styles.inputError : ""}`}
            data-testid={`promo-input-${mode}`}
            disabled={promoBusy}
          />
          <Button
            type="submit"
            variant="secondary"
            size="md"
            loading={promoBusy}
            data-testid={`promo-apply-${mode}`}
          >
            Apply
          </Button>
        </div>
        {promoError && (
          <p
            id={`${inputId}-err`}
            className={styles.fieldError}
            role="alert"
            data-testid={`promo-error-${mode}`}
          >
            {promoError}
          </p>
        )}
        {session.promo_codes.length > 0 && (
          <div className={styles.appliedPromos}>
            {session.promo_codes.map((code) => (
              <span key={code} className={styles.promoTag} data-testid="applied-promo">
                <Tag size={14} aria-hidden="true" />
                <span>{code}</span>
                <button
                  type="button"
                  className={styles.promoRemoveBtn}
                  onClick={() => void handleRemovePromo(code)}
                  disabled={promoBusy}
                  aria-label={`Remove discount code ${code}`}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </span>
            ))}
          </div>
        )}
      </form>

      {freeShippingProgress && (
        <p className={styles.promoLabel} data-testid="checkout-free-shipping-progress">
          {formatFreeShippingBannerMessage(freeShippingProgress)}
        </p>
      )}
      <dl className={styles.totalsList}>
        <div className={styles.totalRow}>
          <dt>Subtotal</dt>
          <dd data-testid={`summary-subtotal-${mode}`}>{formatMoney(subtotal, currency)}</dd>
        </div>

        {discount_total > 0 && (
          <div className={styles.totalRow}>
            <dt>Discount</dt>
            <dd className={styles.discountVal} data-testid={`summary-discount-${mode}`}>
              -{formatMoney(discount_total, currency)}
            </dd>
          </div>
        )}

        <div className={styles.totalRow}>
          <dt>
            {display.shipping.kind === "estimate"
              ? "Standard shipping (estimate)"
              : "Shipping"}
          </dt>
          <dd data-testid={`summary-shipping-${mode}`}>
            {display.shipping.kind === "unknown"
              ? "Calculated next step"
              : display.shipping.amount <= 0
                ? "Free"
                : formatMoney(display.shipping.amount, currency)}
          </dd>
        </div>

        <div className={styles.totalRow}>
          <dt>Estimated tax</dt>
          <dd data-testid={`summary-tax-${mode}`}>{formatMoney(tax_total, currency)}</dd>
        </div>

        <div className={`${styles.totalRow} ${styles.totalFinal}`}>
          <dt>{display.totalIsEstimate ? "Estimated total" : "Total"}</dt>
          <dd data-testid={`summary-total-${mode}`}>{formatMoney(total, currency)}</dd>
        </div>
      </dl>
    </div>
  )

  if (mode === "mobile") {
    return (
      <section className={styles.mobileSummary} aria-label="Order summary">
        <button
          type="button"
          className={styles.mobileSummaryToggle}
          aria-expanded={expanded}
          aria-controls={panelId}
          onClick={() => setExpanded((prev) => !prev)}
          data-testid="mobile-summary-toggle"
        >
          <span className={styles.mobileSummaryToggleLabel}>
            {expanded ? "Hide order summary" : `Show order summary (${cart.count})`}
            {expanded ? (
              <ChevronUp size={18} aria-hidden="true" />
            ) : (
              <ChevronDown size={18} aria-hidden="true" />
            )}
          </span>
          <span className={styles.mobileSummaryTotal}>{formatMoney(total, currency)}</span>
        </button>
        {expanded && (
          <div id={panelId} className={styles.mobileSummaryPanel}>
            {content}
          </div>
        )}
      </section>
    )
  }

  return (
    <aside className={styles.desktopSummary} aria-label="Order summary">
      <div className={styles.summaryCard}>
        <h2 className={styles.summaryHeading}>Order summary</h2>
        {content}
      </div>
    </aside>
  )
}
