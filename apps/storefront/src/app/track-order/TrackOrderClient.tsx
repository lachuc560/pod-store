"use client"

import { formatMoney, formatOrderDate, type AnswerSummaryItem } from "@pod-store/personalizer"
import { AlertCircle, ExternalLink, PackageSearch, XCircle } from "lucide-react"
import Link from "next/link"
import { useEffect, useState, type FormEvent } from "react"
import { formatMinutesLeft, minutesLeftInWindow, normaliseDateRangeText } from "@/lib/dates"
import { Button, StoreImage } from "@/ui"
import { OrderTimeline } from "./OrderTimeline"
import styles from "./page.module.css"

interface TrackingStep {
  id: "placed" | "in_production" | "shipped" | "delivered"
  label: string
  completed: boolean
  current: boolean
  timestamp: string | null
}

interface TrackingShipment {
  parcel_index: number
  total_parcels: number
  status: string
  ship_from_country: string
  carrier: string | null
  tracking_number: string | null
  tracking_url: string | null
  shipped_at: string | null
  delivered_at: string | null
}

interface CancellationInfo {
  eligible: boolean
  cancelled: boolean
  window_minutes: number
  expires_at: string
  reason: string | null
}

interface TrackingResult {
  order_number: string
  placed_at: string
  currency: string
  total: number
  status_step: "placed" | "in_production" | "shipped" | "delivered" | "cancelled"
  status_label: string
  timeline: TrackingStep[]
  tracking: {
    carrier: string | null
    tracking_number: string
    tracking_url: string | null
  } | null
  shipments?: TrackingShipment[]
  cancellation?: CancellationInfo
  delivery_estimate: string | null
  /** True when this browser proved possession (emailed link or confirmation page). */
  verified_access?: boolean
  items: Array<{
    id: string
    title: string
    variant_title: string | null
    quantity: number
    is_personalised: boolean
    /** Only sent with verified access. */
    answers?: AnswerSummaryItem[]
    /** Only sent with verified access. */
    preview_svg?: string | null
    thumbnail: string | null
  }>
}

const CANCEL_NEEDS_LINK_MESSAGE = "Use the link in your order confirmation email to cancel."

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export function TrackOrderClient({
  initialOrderNumber = "",
  accessToken = "",
  storeTimezone = "America/Chicago",
  cancelWindowMinutes = null,
}: {
  initialOrderNumber?: string
  /** Signed order access token from the emailed "Track your order" link (`?t=`). */
  accessToken?: string
  storeTimezone?: string
  /** data/site.json cancellationWindow.minutes; the backend value is the fallback. */
  cancelWindowMinutes?: number | null
}) {
  const [orderNumber, setOrderNumber] = useState(initialOrderNumber)
  const [email, setEmail] = useState("")
  const [fieldErrors, setFieldErrors] = useState<{ orderNumber?: string; email?: string }>({})
  const [lookupError, setLookupError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<TrackingResult | null>(null)
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [cancelBusy, setCancelBusy] = useState(false)
  const [cancelError, setCancelError] = useState<string | null>(null)
  const [cancelSuccess, setCancelSuccess] = useState<string | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())

  const cancelEligible = Boolean(result?.cancellation?.eligible)
  useEffect(() => {
    if (!cancelEligible) return
    setNowMs(Date.now())
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000)
    return () => window.clearInterval(id)
  }, [cancelEligible])

  const windowMinutes =
    typeof cancelWindowMinutes === "number" && cancelWindowMinutes > 0
      ? cancelWindowMinutes
      : (result?.cancellation?.window_minutes ?? null)
  const cancelMinutesLeft =
    result && windowMinutes
      ? minutesLeftInWindow(result.placed_at, windowMinutes, new Date(nowMs))
      : null

  function validateOrderNumber(val: string): string | undefined {
    return val.trim() ? undefined : "Enter your order number."
  }

  function validateEmail(val: string): string | undefined {
    const clean = val.trim()
    // The emailed link's token proves the order on its own; email is then optional.
    if (!clean && accessToken) return undefined
    if (!clean) return "Enter the email address used at checkout."
    if (!EMAIL_RE.test(clean)) return "Enter a valid email address."
    return undefined
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setLookupError(null)
    const errOrder = validateOrderNumber(orderNumber)
    const errEmail = validateEmail(email)
    setFieldErrors({ orderNumber: errOrder, email: errEmail })
    if (errOrder || errEmail) return
    await lookUp(orderNumber, email)
  }

  async function lookUp(orderNumberValue: string, emailValue: string) {

    setBusy(true)
    setResult(null)
    setConfirmCancel(false)
    setCancelError(null)
    setCancelSuccess(null)
    try {
      const res = await fetch("/api/orders/track", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          order_number: orderNumberValue.trim(),
          email: emailValue.trim(),
          ...(accessToken ? { access_token: accessToken } : {}),
        }),
      })
      const json = (await res.json().catch(() => ({}))) as {
        tracking?: TrackingResult
        error?: string
      }
      if (!res.ok || !json.tracking) {
        setLookupError(
          json.error ||
            "We could not find an order matching that order number and email address."
        )
        return
      }
      setResult(json.tracking)
    } catch {
      setLookupError("Could not look up your order right now. Please try again.")
    } finally {
      setBusy(false)
    }
  }

  // Arriving from the emailed link: the token identifies the order, so look it up right away.
  useEffect(() => {
    if (accessToken && initialOrderNumber) void lookUp(initialOrderNumber, "")
    // Runs once for the link the page was opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- lookUp reads only the initial props here
  }, [])

  function handleOpenCancel() {
    setCancelError(null)
    if (!result?.verified_access) {
      setCancelError(CANCEL_NEEDS_LINK_MESSAGE)
      return
    }
    setConfirmCancel(true)
  }

  async function handleConfirmCancel() {
    if (!result) return
    setCancelBusy(true)
    setCancelError(null)
    setCancelSuccess(null)
    try {
      const res = await fetch("/api/orders/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          order_number: result.order_number,
          ...(accessToken ? { access_token: accessToken } : {}),
        }),
      })
      const json = (await res.json().catch(() => ({}))) as {
        cancelled?: boolean
        tracking?: TrackingResult
        error?: string
      }
      if (!res.ok || !json.cancelled) {
        setCancelError(json.error || "This order can no longer be canceled online. Contact support.")
        return
      }
      if (json.tracking) {
        setResult(json.tracking)
      }
      setConfirmCancel(false)
      setCancelSuccess("Your order has been canceled.")
    } catch {
      setCancelError("Could not cancel your order right now. Please try again.")
    } finally {
      setCancelBusy(false)
    }
  }

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <h1 className={styles.heading}>Track your order</h1>
        <p className={styles.subheading}>
          Enter your order number and the email address used at checkout to see current production
          and shipping status.
        </p>
      </header>

      <section className={styles.formCard} aria-label="Order lookup">
        <form onSubmit={handleSubmit} className={styles.form} noValidate>
          <div className={styles.fieldRow}>
            <div className={styles.field}>
              <label htmlFor="track-order-number" className={styles.label}>
                Order number
              </label>
              <input
                id="track-order-number"
                name="order_number"
                type="text"
                autoComplete="off"
                placeholder="e.g. 1001"
                value={orderNumber}
                onChange={(e) => {
                  setOrderNumber(e.target.value)
                  if (fieldErrors.orderNumber) {
                    setFieldErrors((prev) => ({
                      ...prev,
                      orderNumber: validateOrderNumber(e.target.value),
                    }))
                  }
                }}
                onBlur={() =>
                  setFieldErrors((prev) => ({
                    ...prev,
                    orderNumber: validateOrderNumber(orderNumber),
                  }))
                }
                aria-invalid={fieldErrors.orderNumber ? "true" : undefined}
                aria-describedby={fieldErrors.orderNumber ? "track-order-err" : undefined}
                className={`${styles.input} ${fieldErrors.orderNumber ? styles.inputError : ""}`}
                data-testid="track-order-number"
              />
              {fieldErrors.orderNumber && (
                <p id="track-order-err" className={styles.fieldError}>
                  {fieldErrors.orderNumber}
                </p>
              )}
            </div>

            <div className={styles.field}>
              <label htmlFor="track-email" className={styles.label}>
                Email address
              </label>
              <input
                id="track-email"
                name="email"
                type="email"
                autoComplete="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value)
                  if (fieldErrors.email) {
                    setFieldErrors((prev) => ({
                      ...prev,
                      email: validateEmail(e.target.value),
                    }))
                  }
                }}
                onBlur={() =>
                  setFieldErrors((prev) => ({
                    ...prev,
                    email: validateEmail(email),
                  }))
                }
                aria-invalid={fieldErrors.email ? "true" : undefined}
                aria-describedby={fieldErrors.email ? "track-email-err" : undefined}
                className={`${styles.input} ${fieldErrors.email ? styles.inputError : ""}`}
                data-testid="track-email"
              />
              {fieldErrors.email && (
                <p id="track-email-err" className={styles.fieldError}>
                  {fieldErrors.email}
                </p>
              )}
            </div>
          </div>

          {lookupError && (
            <p className={styles.alertError} role="alert" data-testid="track-error">
              {lookupError}
            </p>
          )}

          <div className={styles.actions}>
            <Button
              type="submit"
              variant="primary"
              size="lg"
              loading={busy}
              iconLeft={<PackageSearch size={18} aria-hidden="true" />}
              data-testid="track-submit"
            >
              Find order
            </Button>
          </div>
        </form>
      </section>

      {result && (
        <section
          className={styles.resultCard}
          aria-labelledby="tracking-status-heading"
          data-testid="track-result"
        >
          <div className={styles.resultHeader}>
            <div>
              <p className={styles.orderTag}>Order #{result.order_number}</p>
              <h2 id="tracking-status-heading" className={styles.resultStatus}>
                {result.status_label}
              </h2>
              <p className={styles.resultMeta}>
                Placed {formatOrderDate(result.placed_at, storeTimezone)}, total{" "}
                {formatMoney(result.total, result.currency)}
              </p>
            </div>
            {result.delivery_estimate && (
              <p className={styles.estimatePill}>
                {normaliseDateRangeText(result.delivery_estimate)}
              </p>
            )}
          </div>

          <OrderTimeline
            steps={result.timeline.map((step) => ({
              id: step.id,
              label: step.label,
              completed: step.completed,
              current: step.current,
              detail: step.timestamp ? formatOrderDate(step.timestamp, storeTimezone) : null,
            }))}
          />

          {result.shipments && result.shipments.length > 1 ? (
            <div className={styles.shipmentsSection} data-testid="track-shipments">
              <p className={styles.splitNotice}>
                Your order ships in {result.shipments.length} separate packages from different workshops.
              </p>
              <ul className={styles.shipmentList}>
                {result.shipments.map((s) => (
                  <li key={s.parcel_index} className={styles.carrierBox}>
                    <div>
                      <p className={styles.carrierLabel}>
                        Package {s.parcel_index} of {s.total_parcels} (ships from {s.ship_from_country}), {s.status.replace(/_/g, " ")}
                      </p>
                      <p className={styles.carrierNumber}>
                        {s.tracking_number
                          ? `${s.carrier ? `${s.carrier}: ` : ""}${s.tracking_number}`
                          : "Tracking number pending"}
                      </p>
                    </div>
                    {s.tracking_url && (
                      <a
                        href={s.tracking_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={styles.carrierLink}
                      >
                        <span>Open carrier tracking</span>
                        <ExternalLink size={14} aria-hidden="true" />
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ) : result.tracking ? (
            <div className={styles.carrierBox} data-testid="track-carrier-box">
              <div>
                <p className={styles.carrierLabel}>
                  {result.tracking.carrier ? `${result.tracking.carrier} tracking` : "Tracking number"}
                </p>
                <p className={styles.carrierNumber}>{result.tracking.tracking_number}</p>
              </div>
              {result.tracking.tracking_url && (
                <a
                  href={result.tracking.tracking_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={styles.carrierLink}
                >
                  <span>Open carrier tracking</span>
                  <ExternalLink size={14} aria-hidden="true" />
                </a>
              )}
            </div>
          ) : null}

          {result.cancellation && (
            <div className={styles.cancelBox} data-testid="track-cancellation">
              {cancelSuccess && (
                <p className={styles.cancelSuccess} role="status">
                  {cancelSuccess}
                </p>
              )}
              {cancelError && (
                <p className={styles.alertError} role="alert">
                  <AlertCircle size={16} aria-hidden="true" />
                  <span>{cancelError}</span>
                </p>
              )}
              {result.cancellation.eligible ? (
                !confirmCancel ? (
                  <div className={styles.cancelRow}>
                    <div className={styles.cancelMeta}>
                      {cancelMinutesLeft !== null && cancelMinutesLeft > 0 && (
                        <p className={styles.cancelTimeLeft} data-testid="track-cancel-time-left">
                          {formatMinutesLeft(cancelMinutesLeft)}
                        </p>
                      )}
                      <p className={styles.cancelHint}>
                        Need to cancel? Orders can be canceled within {windowMinutes ?? result.cancellation.window_minutes} minutes of
                        ordering, before production begins.
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="destructive"
                      className={styles.cancelOutline}
                      size="md"
                      iconLeft={<XCircle size={16} aria-hidden="true" />}
                      onClick={handleOpenCancel}
                      data-testid="track-cancel-open"
                    >
                      Cancel order
                    </Button>
                  </div>
                ) : (
                  <div className={styles.cancelConfirm} role="region" aria-label="Confirm order cancellation">
                    <p className={styles.cancelHint}>
                      Cancel order #{result.order_number}? This stops production and cannot be undone.
                    </p>
                    <div className={styles.cancelActions}>
                      <Button
                        type="button"
                        variant="destructive"
                        size="md"
                        loading={cancelBusy}
                        onClick={handleConfirmCancel}
                        data-testid="track-cancel-confirm"
                      >
                        Yes, cancel order
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="md"
                        disabled={cancelBusy}
                        onClick={() => setConfirmCancel(false)}
                      >
                        Keep order
                      </Button>
                    </div>
                  </div>
                )
              ) : (
                <p className={styles.cancelHint}>
                  {result.cancellation.reason || "This order can no longer be canceled online."}
                </p>
              )}
            </div>
          )}

          <div className={styles.itemsSection}>
            <h3 className={styles.itemsHeading}>Items</h3>
            <ul className={styles.itemList}>
              {result.items.map((item) => (
                <li key={item.id} className={styles.itemRow}>
                  <div className={styles.itemMedia}>
                    {item.preview_svg ? (
                      <div
                        className={styles.itemPreviewSvg}
                        aria-label={`${item.title} personalized preview`}
                        dangerouslySetInnerHTML={{ __html: item.preview_svg }}
                      />
                    ) : item.thumbnail ? (
                      <StoreImage
                        src={item.thumbnail}
                        alt={item.title}
                        width={64}
                        height={64}
                        className={styles.itemThumb}
                      />
                    ) : (
                      <div className={styles.itemThumbFallback} aria-hidden="true">
                        Item
                      </div>
                    )}
                  </div>
                  <div className={styles.itemBody}>
                    <p className={styles.itemTitle}>{item.title}</p>
                    {item.variant_title && (
                      <p className={styles.itemVariant}>{item.variant_title}</p>
                    )}
                    <p className={styles.itemVariant}>Qty {item.quantity}</p>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      <p className={styles.subtitle}>
        Need help with an order?{" "}
        <Link
          href={
            result
              ? `/support?order=${encodeURIComponent(result.order_number)}`
              : "/support"
          }
          data-testid="need-help-link"
        >
          Submit a support ticket
        </Link>
      </p>
    </div>
  )
}
