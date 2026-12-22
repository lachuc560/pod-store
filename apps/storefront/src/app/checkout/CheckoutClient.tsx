"use client"

import { formatMoney } from "@pod-store/personalizer"
import { AlertCircle, Check, ShieldCheck, Truck } from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useEffect, useRef, useState, type FormEvent } from "react"
import { useCart } from "@/components/CartContext"
import { emitAnalyticsEvent } from "@/lib/analytics-client"
import type { EnrichedCart } from "@/lib/cart-server"
import type {
  CheckoutPrefill,
  CheckoutSession,
  CheckoutShippingOption,
  ClientPayment,
} from "@/lib/checkout-server"
import { formatDateRange, normaliseDateRangeText } from "@/lib/dates"
import {
  normalizeUsStateCode,
  normalizeUsZip,
  validateUsCity,
  validateUsPhone,
  validateUsStreetAddress,
  validateUsZipForState,
} from "@/lib/us-address"
import { US_STATES } from "@/lib/us-states"
import { Button } from "@/ui/Button"
import { Listbox } from "@/ui/Listbox"
import { CheckoutSummary } from "./CheckoutSummary"
import { StripePaymentFields, type StripePaymentHandle } from "./StripePaymentFields"
import styles from "./page.module.css"

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

interface ContactFormValues {
  email: string
  marketing_consent: boolean
  first_name: string
  last_name: string
  address_1: string
  address_2: string
  city: string
  province: string
  postal_code: string
  phone: string
}

type FieldKey = keyof Omit<ContactFormValues, "marketing_consent">

const FIELD_IDS: Record<FieldKey, string> = {
  email: "checkout-email",
  first_name: "checkout-first-name",
  last_name: "checkout-last-name",
  address_1: "checkout-address1",
  address_2: "checkout-address2",
  city: "checkout-city",
  province: "checkout-state",
  postal_code: "checkout-postal",
  phone: "checkout-phone",
}

function validateSingleField(key: FieldKey, values: ContactFormValues): string | null {
  const val = values[key].trim()
  switch (key) {
    case "email":
      if (!val) return "Enter your email address for order updates."
      if (!EMAIL_RE.test(val)) return "Enter a valid email address."
      return null
    case "first_name":
      return val ? null : "Enter a first name."
    case "last_name":
      return val ? null : "Enter a last name."
    case "address_1":
      return validateUsStreetAddress(val)
    case "city":
      return validateUsCity(val)
    case "province":
      return normalizeUsStateCode(val) ? null : "Select a US state."
    case "postal_code":
      return validateUsZipForState(val, normalizeUsStateCode(values.province))
    case "phone":
      return validateUsPhone(val)
    default:
      return null
  }
}

function validateAllContactFields(values: ContactFormValues): Partial<Record<FieldKey, string>> {
  const keys: FieldKey[] = [
    "email",
    "first_name",
    "last_name",
    "address_1",
    "city",
    "province",
    "postal_code",
    "phone",
  ]
  const errs: Partial<Record<FieldKey, string>> = {}
  for (const k of keys) {
    const msg = validateSingleField(k, values)
    if (msg) errs[k] = msg
  }
  return errs
}

/** "Estimated arrival Dec 11 to Dec 18", from the option's dates when present. */
function shippingEstimateText(opt: CheckoutShippingOption): string | null {
  const range = formatDateRange(opt.arrival_start, opt.arrival_end)
  if (range) return `Estimated arrival ${range}`
  return opt.estimate_label ? normaliseDateRangeText(opt.estimate_label) : null
}

/** Moves focus to the field an error-summary link names (inputs and the State listbox). */
function focusFieldById(id: string) {
  const target = document.getElementById(id)
  if (!target) return
  const focusable = target.matches("input, button, textarea")
    ? target
    : target.querySelector<HTMLElement>("button, input, textarea")
  target.scrollIntoView({ block: "center" })
  focusable?.focus({ preventScroll: true })
}

function makeClientIdempotencyKey(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID()}`
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`
}

export function CheckoutClient({
  initialCart,
  initialSession,
  prefill = null,
  premiumShippingBenefit = null,
}: {
  initialCart: EnrichedCart
  initialSession: CheckoutSession
  /** Cart values, or a signed-in customer's email and default address when the cart has none. */
  prefill?: CheckoutPrefill | null
  premiumShippingBenefit?: string | null
}) {
  const router = useRouter()
  const { refreshCart } = useCart()

  const [session, setSession] = useState<CheckoutSession>(initialSession)
  const [activeStep, setActiveStep] = useState<1 | 2 | 3>(1)
  const [step1Done, setStep1Done] = useState(
    Boolean(initialSession.email && initialSession.shipping_address?.address_1)
  )
  const [step2Done, setStep2Done] = useState(Boolean(initialSession.selected_shipping_option_id))

  const [form, setForm] = useState<ContactFormValues>(() => {
    const addr = prefill?.shipping_address ?? initialSession.shipping_address
    return {
      email: prefill?.email || initialSession.email || "",
      marketing_consent: false,
      first_name: addr?.first_name || "",
      last_name: addr?.last_name || "",
      address_1: addr?.address_1 || "",
      address_2: addr?.address_2 || "",
      city: addr?.city || "",
      province: addr?.province || "",
      postal_code: addr?.postal_code || "",
      phone: addr?.phone || "",
    }
  })

  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldKey, string>>>({})
  const [showErrorSummary, setShowErrorSummary] = useState(false)
  const [step1Busy, setStep1Busy] = useState(false)
  const [step1Error, setStep1Error] = useState<string | null>(null)

  const [selectedShippingId, setSelectedShippingId] = useState<string>(() => {
    if (initialSession.selected_shipping_option_id) {
      return initialSession.selected_shipping_option_id
    }
    const pref = initialSession.preferred_shipping_code
    if (pref) {
      const matched = initialSession.shipping_options.find((o) => o.code === pref)
      if (matched) return matched.id
    }
    return initialSession.shipping_options[0]?.id || ""
  })
  const [step2Busy, setStep2Busy] = useState(false)
  const [step2Error, setStep2Error] = useState<string | null>(null)

  const [selectedProviderId, setSelectedProviderId] = useState<string>(
    initialSession.active_payment_session?.provider_id ||
      initialSession.payment_providers[0]?.id ||
      ""
  )
  const [placeBusy, setPlaceBusy] = useState(false)
  const [placeError, setPlaceError] = useState<string | null>(null)
  const [clientPayment, setClientPayment] = useState<ClientPayment | null>(null)
  const [paymentInitBusy, setPaymentInitBusy] = useState(false)
  const [finishingReturn, setFinishingReturn] = useState(false)
  const stripeHandleRef = useRef<StripePaymentHandle>(null)
  const returnHandledRef = useRef(false)
  const paymentInitSeqRef = useRef(0)

  useEffect(() => {
    emitAnalyticsEvent({
      event_name: "begin_checkout",
      path: "/checkout",
      metadata: { items: initialCart.count, total: initialSession.totals.total },
    })
  }, [initialCart.count, initialSession.totals.total])

  const completeIdemKeyRef = useRef<string>(makeClientIdempotencyKey("complete"))
  const errorSummaryRef = useRef<HTMLDivElement>(null)
  const step1HeadingRef = useRef<HTMLHeadingElement>(null)
  const step2HeadingRef = useRef<HTMLHeadingElement>(null)
  const step3HeadingRef = useRef<HTMLHeadingElement>(null)
  const prevActiveStepRef = useRef<1 | 2 | 3>(1)

  useEffect(() => {
    if (prevActiveStepRef.current === activeStep) return
    prevActiveStepRef.current = activeStep
    const target =
      activeStep === 2
        ? step2HeadingRef.current
        : activeStep === 3
          ? step3HeadingRef.current
          : step1HeadingRef.current
    if (!target) return
    const rafId = requestAnimationFrame(() => {
      target.scrollIntoView({ behavior: "auto", block: "start" })
      target.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(rafId)
  }, [activeStep])

  function updateField<K extends keyof ContactFormValues>(key: K, value: ContactFormValues[K]) {
    setForm((prev) => {
      const next = { ...prev, [key]: value }
      if (key !== "marketing_consent" && (fieldErrors[key as FieldKey] || (key === "province" && fieldErrors.postal_code))) {
        setFieldErrors((old) => {
          const copy = { ...old }
          if (fieldErrors[key as FieldKey]) {
            const err = validateSingleField(key as FieldKey, next)
            if (err) copy[key as FieldKey] = err
            else delete copy[key as FieldKey]
          }
          if (key === "province" && copy.postal_code) {
            const zipErr = validateSingleField("postal_code", next)
            if (zipErr) copy.postal_code = zipErr
            else delete copy.postal_code
          }
          return copy
        })
      }
      return next
    })
  }

  function handleFieldBlur(key: FieldKey) {
    const err = validateSingleField(key, form)
    setFieldErrors((prev) => {
      const copy = { ...prev }
      if (err) copy[key] = err
      else delete copy[key]
      return copy
    })
  }

  async function handleStep1Submit(e: FormEvent) {
    e.preventDefault()
    setStep1Error(null)
    const errs = validateAllContactFields(form)
    setFieldErrors(errs)
    if (Object.keys(errs).length > 0) {
      setShowErrorSummary(true)
      setTimeout(() => errorSummaryRef.current?.focus(), 0)
      return
    }

    setShowErrorSummary(false)
    setStep1Busy(true)
    try {
      const res = await fetch("/api/checkout/contact-address", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: form.email.trim(),
          marketing_consent: form.marketing_consent,
          shipping_address: {
            first_name: form.first_name.trim(),
            last_name: form.last_name.trim(),
            address_1: form.address_1.trim(),
            address_2: form.address_2.trim(),
            city: form.city.trim(),
            province: normalizeUsStateCode(form.province) || form.province.trim(),
            postal_code: normalizeUsZip(form.postal_code),
            country_code: "us",
            phone: form.phone.trim(),
          },
        }),
      })
      const json = (await res.json().catch(() => ({}))) as {
        checkout?: CheckoutSession
        error?: string
        field_errors?: Partial<Record<FieldKey, string>>
      }
      if (!res.ok || !json.checkout) {
        if (json.field_errors) {
          setFieldErrors(json.field_errors)
          setShowErrorSummary(true)
        }
        setStep1Error(json.error || "Please check your contact and address details.")
        return
      }

      setSession(json.checkout)
      if (!selectedShippingId && json.checkout.shipping_options.length > 0) {
        const pref = json.checkout.preferred_shipping_code
        const matched = pref
          ? json.checkout.shipping_options.find((o) => o.code === pref)
          : undefined
        setSelectedShippingId((matched || json.checkout.shipping_options[0]).id)
      }
      setStep1Done(true)
      setActiveStep(2)
    } catch {
      setStep1Error("Could not save your address right now. Please try again.")
    } finally {
      setStep1Busy(false)
    }
  }

  async function handleStep2Submit(e: FormEvent) {
    e.preventDefault()
    setStep2Error(null)
    const chosenId = selectedShippingId || session.shipping_options[0]?.id || ""
    if (!chosenId) {
      setStep2Error("Select a delivery method to continue.")
      return
    }

    setStep2Busy(true)
    try {
      const res = await fetch("/api/checkout/shipping", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ option_id: chosenId }),
      })
      const json = (await res.json().catch(() => ({}))) as {
        checkout?: CheckoutSession
        error?: string
      }
      if (!res.ok || !json.checkout) {
        setStep2Error(json.error || "Could not save your delivery method.")
        return
      }

      const providerId = selectedProviderId || json.checkout.payment_providers[0]?.id || ""
      setSession(json.checkout)
      if (providerId) {
        setSelectedProviderId(providerId)
        const started = await startPayment(providerId)
        setPlaceError(started.ok ? null : started.error)
      }
      setStep2Done(true)
      setActiveStep(3)
    } catch {
      setStep2Error("Could not save your delivery method right now. Please try again.")
    } finally {
      setStep2Busy(false)
    }
  }

  /**
   * Opens (or re-checks) the payment for one provider. With `expectedTotal` the server
   * refuses when its own total differs, before any card or PayPal approval happens.
   */
  async function startPayment(
    providerId: string,
    expectedTotal?: number
  ): Promise<
    { ok: true; payment: ClientPayment | null } | { ok: false; error: string; alreadyPaid?: boolean }
  > {
    const seq = ++paymentInitSeqRef.current
    const fallback = "We could not start this payment method. Try again or choose another one."
    setPaymentInitBusy(true)
    try {
      const res = await fetch("/api/checkout/payment-session", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": makeClientIdempotencyKey("paysess"),
        },
        body: JSON.stringify({
          provider_id: providerId,
          ...(expectedTotal === undefined ? {} : { expected_total: expectedTotal }),
        }),
      })
      const json = (await res.json().catch(() => ({}))) as {
        checkout?: CheckoutSession
        client_payment?: ClientPayment | null
        error?: string
        code?: string
      }
      // A slower answer for a method the shopper already left must not overwrite the new one.
      if (seq !== paymentInitSeqRef.current) return { ok: false, error: fallback }
      if (json.checkout) setSession(json.checkout)
      if (!res.ok) {
        setClientPayment(null)
        return {
          ok: false,
          error: json.error || fallback,
          // The order or its payment already went through and only our answer got lost.
          alreadyPaid: json.code === "ORDER_EXISTS" || json.code === "PAYMENT_TAKEN",
        }
      }
      setClientPayment(json.client_payment ?? null)
      return { ok: true, payment: json.client_payment ?? null }
    } catch {
      return { ok: false, error: fallback }
    } finally {
      if (seq === paymentInitSeqRef.current) setPaymentInitBusy(false)
    }
  }

  async function handleSelectProvider(providerId: string) {
    setSelectedProviderId(providerId)
    setPlaceError(null)
    setClientPayment(null)
    const started = await startPayment(providerId)
    if (!started.ok) {
      setPlaceError(
        started.alreadyPaid ? "Your payment already went through. Place your order to finish." : started.error
      )
    }
  }

  /** A promo code changes the total, which cancels the open payment, so open a new one. */
  function handleSummaryUpdate(next: CheckoutSession) {
    const totalChanged = next.totals.total !== session.totals.total
    setSession(next)
    if (totalChanged && activeStep === 3 && selectedProviderId) {
      void handleSelectProvider(selectedProviderId)
    }
  }

  async function handlePlaceOrder(e: FormEvent) {
    e.preventDefault()
    setPlaceError(null)
    const provider =
      session.payment_providers.find((p) => p.id === selectedProviderId) ||
      session.payment_providers[0]
    if (!provider) {
      setPlaceError("No payment method is available for this region.")
      return
    }

    setPlaceBusy(true)
    let leavingPage = false
    try {
      if (provider.code === "paypal") {
        const started = await startPayment(provider.id, session.totals.total)
        if (!started.ok) {
          // Finishing returns the existing order. Starting another payment would charge twice.
          if (started.alreadyPaid) await completeOrder(provider.id, provider.code)
          else setPlaceError(started.error)
          return
        }
        if (started.payment?.provider !== "paypal") {
          setPlaceError("PayPal did not respond. Try again or choose another payment method.")
          return
        }
        leavingPage = true
        window.location.assign(started.payment.approve_url)
        return
      }

      if (provider.code === "stripe") {
        const cardForm = stripeHandleRef.current
        const invalid = cardForm ? await cardForm.validate() : "The card form is still loading. Wait a moment and try again."
        if (invalid) {
          setPlaceError(invalid)
          return
        }
        const before = clientPayment?.provider === "stripe" ? clientPayment.client_secret : null
        const started = await startPayment(provider.id, session.totals.total)
        if (!started.ok) {
          // Finishing returns the existing order. Starting another payment would charge twice.
          if (started.alreadyPaid) await completeOrder(provider.id, provider.code)
          else setPlaceError(started.error)
          return
        }
        if (started.payment?.provider !== "stripe" || started.payment.client_secret !== before) {
          setPlaceError("Your order changed, so the card form was reset. Enter your card again.")
          return
        }
        const declined = await cardForm!.confirm({ email: form.email.trim(), phone: form.phone.trim() })
        if (declined) {
          setPlaceError(declined)
          return
        }
      }

      await completeOrder(provider.id, provider.code)
    } finally {
      if (!leavingPage) setPlaceBusy(false)
    }
  }

  async function completeOrder(providerId: string, providerCode: string): Promise<void> {
    try {
      const res = await fetch("/api/checkout/complete", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": completeIdemKeyRef.current,
        },
        body: JSON.stringify({ provider_id: providerId, expected_total: session.totals.total }),
      })
      const json = (await res.json().catch(() => ({}))) as {
        type?: string
        order_id?: string
        order?: { order_id: string }
        error?: string
        code?: string
        cart_refreshed?: boolean
        reference_id?: string
      }

      const resolvedOrderId = json.order_id || json.order?.order_id || ""
      if (!res.ok || json.type !== "order" || !resolvedOrderId) {
        // Generate a fresh key only on 4xx validation failure; keep key stable on 5xx so retry is idempotent
        if (res.status >= 400 && res.status < 500) {
          completeIdemKeyRef.current = makeClientIdempotencyKey("complete")
        }
        if (json.code === "CART_REFRESH_REQUIRED" || json.code === "TOTAL_CHANGED") {
          if (json.code === "CART_REFRESH_REQUIRED" && !json.cart_refreshed) {
            await fetch("/api/cart/refresh", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: "{}",
            }).catch(() => {})
          }
          await refreshCart()
          const sessionRes = await fetch("/api/checkout/session", { cache: "no-store" }).catch(
            () => null
          )
          if (sessionRes?.ok) {
            const sessionJson = (await sessionRes.json().catch(() => ({}))) as {
              checkout?: CheckoutSession
            }
            if (sessionJson.checkout) {
              setSession(sessionJson.checkout)
            }
          }
        }
        const msg =
          json.error ||
          "We could not finish your order. Try again: you will not be charged twice. If this keeps happening, contact support."
        // The failed attempt released its hold, so the card form needs a fresh payment.
        if (providerCode === "stripe" && res.status < 500) {
          await startPayment(providerId)
        }
        setPlaceError(json.reference_id ? `${msg} Reference: ${json.reference_id}` : msg)
        return
      }

      emitAnalyticsEvent({
        event_name: "purchase",
        path: "/checkout",
        metadata: {
          order_id: resolvedOrderId,
          total: session.totals.total,
          currency: session.currency,
        },
      })
      await refreshCart()
      router.push(`/order/${encodeURIComponent(resolvedOrderId)}`)
    } catch {
      setPlaceError("Network error while placing your order. Please try again.")
    }
  }

  // Back from PayPal, or from a bank page that a card payment had to visit.
  useEffect(() => {
    if (returnHandledRef.current) return
    returnHandledRef.current = true
    const params = new URLSearchParams(window.location.search)
    const express = params.get("express")
    const paypal = params.get("paypal")
    const stripe = params.get("stripe")
    const code = paypal ? "paypal" : stripe ? "stripe" : express
    const provider = session.payment_providers.find((p) => p.code === code)
    if (!provider) return
    setSelectedProviderId(provider.id)
    if (!paypal && !stripe) return

    window.history.replaceState(null, "", "/checkout")
    setActiveStep(3)
    if (paypal === "cancelled") {
      setPlaceError("You left PayPal before approving the payment. Nothing was charged.")
      return
    }
    if (stripe && params.get("redirect_status") === "failed") {
      setPlaceError("Your bank did not approve the payment. Nothing was charged. Try another card.")
      void startPayment(provider.id)
      return
    }
    setFinishingReturn(true)
    void completeOrder(provider.id, provider.code).finally(() => setFinishingReturn(false))
    // Runs once on arrival: the address bar says what happened at the provider.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const chosenShippingOption = session.shipping_options.find(
    (o) => o.id === (session.selected_shipping_option_id || selectedShippingId)
  )
  const isProduction = process.env.NODE_ENV === "production"
  const chosenProvider = session.payment_providers.find((p) => p.id === selectedProviderId)
  const errorEntries = Object.entries(fieldErrors) as Array<[FieldKey, string]>
  const chosenEstimateText = chosenShippingOption ? shippingEstimateText(chosenShippingOption) : null

  return (
    <div className={styles.page}>
      <div className={styles.headerRow}>
        <div>
          <h1 className={styles.heading}>Checkout</h1>
          <p className={styles.guestNote}>Guest checkout. No account needed.</p>
        </div>
      </div>

      <CheckoutSummary
        cart={initialCart}
        session={session}
        onSessionUpdate={handleSummaryUpdate}
        mode="mobile"
      />

      <div className={styles.layoutGrid}>
        <div className={styles.stepsColumn}>
          {/* STEP 1: CONTACT & SHIPPING ADDRESS */}
          <section
            className={styles.stepCard}
            aria-labelledby="step-1-heading"
            data-testid="checkout-step-1"
          >
            <div className={styles.stepHeader}>
              <div className={styles.stepTitleGroup}>
                <span
                  className={`${styles.stepNumber} ${step1Done && activeStep !== 1 ? styles.stepNumberDone : ""}`}
                  aria-hidden="true"
                >
                  {step1Done && activeStep !== 1 ? <Check size={14} /> : "1"}
                </span>
                <h2
                  id="step-1-heading"
                  ref={step1HeadingRef}
                  tabIndex={-1}
                  className={styles.stepTitle}
                >
                  Contact and shipping address
                </h2>
              </div>
              {step1Done && activeStep !== 1 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setActiveStep(1)}
                  data-testid="step1-edit"
                >
                  Edit
                </Button>
              )}
            </div>

            {activeStep !== 1 && step1Done ? (
              <div className={styles.collapsedSummary} data-testid="step1-summary">
                <p>{form.email}</p>
                <p>
                  {form.first_name} {form.last_name}, {form.address_1}
                  {form.address_2 ? `, ${form.address_2}` : ""}, {form.city}, {form.province}{" "}
                  {form.postal_code}
                </p>
              </div>
            ) : (
              <form onSubmit={handleStep1Submit} className={styles.stepForm} noValidate>
                {showErrorSummary && errorEntries.length > 0 && (
                  <div
                    ref={errorSummaryRef}
                    tabIndex={-1}
                    role="alert"
                    className={styles.errorSummary}
                    data-testid="checkout-error-summary"
                  >
                    <div className={styles.errorSummaryTitle}>
                      <AlertCircle size={18} aria-hidden="true" />
                      <span>Please fix {errorEntries.length} required {errorEntries.length === 1 ? "field" : "fields"}:</span>
                    </div>
                    <ul className={styles.errorSummaryList}>
                      {errorEntries.map(([key, message]) => (
                        <li key={key}>
                          <a
                            href={`#${FIELD_IDS[key]}`}
                            className={styles.errorSummaryLink}
                            onClick={(e) => {
                              e.preventDefault()
                              focusFieldById(FIELD_IDS[key])
                            }}
                          >
                            {message}
                          </a>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {step1Error && (
                  <p className={styles.formAlert} role="alert">
                    {step1Error}
                  </p>
                )}

                <fieldset className={styles.fieldset}>
                  <legend className={styles.legend}>Contact</legend>
                  <div className={styles.field}>
                    <label htmlFor={FIELD_IDS.email} className={styles.label}>
                      Email address
                    </label>
                    <input
                      id={FIELD_IDS.email}
                      name="email"
                      type="email"
                      autoComplete="email"
                      required
                      value={form.email}
                      onChange={(e) => updateField("email", e.target.value)}
                      onBlur={() => handleFieldBlur("email")}
                      aria-invalid={fieldErrors.email ? "true" : undefined}
                      aria-describedby={fieldErrors.email ? `${FIELD_IDS.email}-err` : undefined}
                      className={`${styles.input} ${fieldErrors.email ? styles.inputError : ""}`}
                      data-testid="checkout-email"
                    />
                    {fieldErrors.email && (
                      <p
                        id={`${FIELD_IDS.email}-err`}
                        className={styles.fieldError}
                        data-testid="error-email"
                      >
                        {fieldErrors.email}
                      </p>
                    )}
                  </div>

                  <label htmlFor="checkout-marketing" className={styles.checkboxRow}>
                    <input
                      id="checkout-marketing"
                      type="checkbox"
                      checked={form.marketing_consent}
                      onChange={(e) => updateField("marketing_consent", e.target.checked)}
                      className={styles.checkboxInput}
                      data-testid="checkout-marketing"
                    />
                    <span>Email me new designs, offers and reminders about items in my cart (optional)</span>
                  </label>
                </fieldset>

                <fieldset className={styles.fieldset}>
                  <legend className={styles.legend}>Shipping address (United States)</legend>

                  <div className={styles.twoCol}>
                    <div className={styles.field}>
                      <label htmlFor={FIELD_IDS.first_name} className={styles.label}>
                        First name
                      </label>
                      <input
                        id={FIELD_IDS.first_name}
                        name="first_name"
                        type="text"
                        autoComplete="given-name"
                        required
                        value={form.first_name}
                        onChange={(e) => updateField("first_name", e.target.value)}
                        onBlur={() => handleFieldBlur("first_name")}
                        aria-invalid={fieldErrors.first_name ? "true" : undefined}
                        aria-describedby={
                          fieldErrors.first_name ? `${FIELD_IDS.first_name}-err` : undefined
                        }
                        className={`${styles.input} ${
                          fieldErrors.first_name ? styles.inputError : ""
                        }`}
                        data-testid="checkout-first-name"
                      />
                      {fieldErrors.first_name && (
                        <p id={`${FIELD_IDS.first_name}-err`} className={styles.fieldError}>
                          {fieldErrors.first_name}
                        </p>
                      )}
                    </div>

                    <div className={styles.field}>
                      <label htmlFor={FIELD_IDS.last_name} className={styles.label}>
                        Last name
                      </label>
                      <input
                        id={FIELD_IDS.last_name}
                        name="last_name"
                        type="text"
                        autoComplete="family-name"
                        required
                        value={form.last_name}
                        onChange={(e) => updateField("last_name", e.target.value)}
                        onBlur={() => handleFieldBlur("last_name")}
                        aria-invalid={fieldErrors.last_name ? "true" : undefined}
                        aria-describedby={
                          fieldErrors.last_name ? `${FIELD_IDS.last_name}-err` : undefined
                        }
                        className={`${styles.input} ${
                          fieldErrors.last_name ? styles.inputError : ""
                        }`}
                        data-testid="checkout-last-name"
                      />
                      {fieldErrors.last_name && (
                        <p id={`${FIELD_IDS.last_name}-err`} className={styles.fieldError}>
                          {fieldErrors.last_name}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className={styles.field}>
                    <label htmlFor={FIELD_IDS.address_1} className={styles.label}>
                      Street address
                    </label>
                    <input
                      id={FIELD_IDS.address_1}
                      name="address_1"
                      type="text"
                      autoComplete="address-line1"
                      required
                      value={form.address_1}
                      onChange={(e) => updateField("address_1", e.target.value)}
                      onBlur={() => handleFieldBlur("address_1")}
                      aria-invalid={fieldErrors.address_1 ? "true" : undefined}
                      aria-describedby={
                        fieldErrors.address_1 ? `${FIELD_IDS.address_1}-err` : undefined
                      }
                      className={`${styles.input} ${fieldErrors.address_1 ? styles.inputError : ""}`}
                      data-testid="checkout-address1"
                    />
                    {fieldErrors.address_1 && (
                      <p id={`${FIELD_IDS.address_1}-err`} className={styles.fieldError}>
                        {fieldErrors.address_1}
                      </p>
                    )}
                  </div>

                  <div className={styles.field}>
                    <label htmlFor={FIELD_IDS.address_2} className={styles.label}>
                      Apartment, suite, etc. (optional)
                    </label>
                    <input
                      id={FIELD_IDS.address_2}
                      name="address_2"
                      type="text"
                      autoComplete="address-line2"
                      value={form.address_2}
                      onChange={(e) => updateField("address_2", e.target.value)}
                      className={styles.input}
                      data-testid="checkout-address2"
                    />
                  </div>

                  <div className={styles.threeCol}>
                    <div className={styles.field}>
                      <label htmlFor={FIELD_IDS.city} className={styles.label}>
                        City
                      </label>
                      <input
                        id={FIELD_IDS.city}
                        name="city"
                        type="text"
                        autoComplete="address-level2"
                        required
                        value={form.city}
                        onChange={(e) => updateField("city", e.target.value)}
                        onBlur={() => handleFieldBlur("city")}
                        aria-invalid={fieldErrors.city ? "true" : undefined}
                        aria-describedby={fieldErrors.city ? `${FIELD_IDS.city}-err` : undefined}
                        className={`${styles.input} ${fieldErrors.city ? styles.inputError : ""}`}
                        data-testid="checkout-city"
                      />
                      {fieldErrors.city && (
                        <p id={`${FIELD_IDS.city}-err`} className={styles.fieldError}>
                          {fieldErrors.city}
                        </p>
                      )}
                    </div>

                    <div id={FIELD_IDS.province} className={styles.field}>
                      <Listbox
                        label="State"
                        options={US_STATES}
                        value={form.province}
                        onChange={(val) => updateField("province", val)}
                        placeholder="Select state"
                        error={fieldErrors.province}
                        fullWidth
                        testId="checkout-state"
                        className={styles.stateListbox}
                      />
                    </div>

                    <div className={styles.field}>
                      <label htmlFor={FIELD_IDS.postal_code} className={styles.label}>
                        ZIP code
                      </label>
                      <input
                        id={FIELD_IDS.postal_code}
                        name="postal_code"
                        type="text"
                        inputMode="numeric"
                        autoComplete="postal-code"
                        required
                        value={form.postal_code}
                        onChange={(e) => updateField("postal_code", e.target.value)}
                        onBlur={() => handleFieldBlur("postal_code")}
                        aria-invalid={fieldErrors.postal_code ? "true" : undefined}
                        aria-describedby={
                          fieldErrors.postal_code ? `${FIELD_IDS.postal_code}-err` : undefined
                        }
                        className={`${styles.input} ${
                          fieldErrors.postal_code ? styles.inputError : ""
                        }`}
                        data-testid="checkout-postal"
                      />
                      {fieldErrors.postal_code && (
                        <p
                          id={`${FIELD_IDS.postal_code}-err`}
                          className={styles.fieldError}
                          data-testid="error-postal"
                        >
                          {fieldErrors.postal_code}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className={styles.field}>
                    <label htmlFor={FIELD_IDS.phone} className={styles.label}>
                      Phone for delivery updates (optional)
                    </label>
                    <input
                      id={FIELD_IDS.phone}
                      name="phone"
                      type="tel"
                      autoComplete="tel"
                      value={form.phone}
                      onChange={(e) => updateField("phone", e.target.value)}
                      onBlur={() => handleFieldBlur("phone")}
                      aria-invalid={fieldErrors.phone ? "true" : undefined}
                      aria-describedby={fieldErrors.phone ? `${FIELD_IDS.phone}-err` : undefined}
                      className={`${styles.input} ${fieldErrors.phone ? styles.inputError : ""}`}
                      data-testid="checkout-phone"
                    />
                    {fieldErrors.phone && (
                      <p id={`${FIELD_IDS.phone}-err`} className={styles.fieldError}>
                        {fieldErrors.phone}
                      </p>
                    )}
                  </div>
                </fieldset>

                <div className={styles.stepActions}>
                  <Button
                    type="submit"
                    variant="primary"
                    size="lg"
                    loading={step1Busy}
                    data-testid="step1-continue"
                  >
                    Continue to delivery
                  </Button>
                </div>
              </form>
            )}
          </section>

          {/* STEP 2: DELIVERY METHOD */}
          <section
            className={styles.stepCard}
            aria-labelledby="step-2-heading"
            data-testid="checkout-step-2"
          >
            <div className={styles.stepHeader}>
              <div className={styles.stepTitleGroup}>
                <span
                  className={`${styles.stepNumber} ${step2Done && activeStep !== 2 ? styles.stepNumberDone : ""}`}
                  aria-hidden="true"
                >
                  {step2Done && activeStep !== 2 ? <Check size={14} /> : "2"}
                </span>
                <h2
                  id="step-2-heading"
                  ref={step2HeadingRef}
                  tabIndex={-1}
                  className={styles.stepTitle}
                >
                  Delivery method
                </h2>
              </div>
              {step2Done && activeStep !== 2 && step1Done && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setActiveStep(2)}
                  data-testid="step2-edit"
                >
                  Edit
                </Button>
              )}
            </div>

            {activeStep < 2 ? (
              <p className={styles.stepHint}>
                Enter your shipping address above to confirm delivery options and arrival dates.
              </p>
            ) : activeStep > 2 && step2Done && chosenShippingOption ? (
              <div className={styles.collapsedSummary} data-testid="step2-summary">
                <p>
                  <strong>{chosenShippingOption.name}</strong>,{" "}
                  {chosenShippingOption.amount <= 0
                    ? "Free"
                    : formatMoney(chosenShippingOption.amount, chosenShippingOption.currency)}
                </p>
                {chosenEstimateText && <p>{chosenEstimateText}</p>}
              </div>
            ) : (
              <form onSubmit={handleStep2Submit} className={styles.stepForm} noValidate>
                {step2Error && (
                  <p className={styles.formAlert} role="alert">
                    {step2Error}
                  </p>
                )}

                {session.shipping_options.length === 0 ? (
                  <p className={styles.stepHint}>
                    No shipping options are configured for this destination yet.
                  </p>
                ) : (
                  <fieldset className={styles.fieldset}>
                    <legend className={styles.srOnly}>Choose a delivery method</legend>
                    <div className={styles.radioGroup}>
                      {session.shipping_options.map((opt) => {
                        const estimateText = shippingEstimateText(opt)
                        const checked = (selectedShippingId || session.shipping_options[0]?.id) === opt.id
                        const isPremium = opt.code === "premium" || /premium/i.test(opt.name)
                        return (
                          <label
                            key={opt.id}
                            className={`${styles.radioCard} ${
                              checked ? styles.radioCardSelected : ""
                            }`}
                            data-testid="shipping-option-card"
                            data-shipping-code={opt.code || (isPremium ? "premium" : "standard")}
                          >
                            <input
                              type="radio"
                              name="shipping_option"
                              value={opt.id}
                              checked={checked}
                              onChange={() => setSelectedShippingId(opt.id)}
                              className={styles.radioInput}
                            />
                            <span className={styles.radioCardBody}>
                              <span className={styles.radioCardTopRow} data-testid="shipping-option-row-1">
                                <span className={styles.radioCardTitle}>{opt.name}</span>
                                <span className={styles.radioCardPrice}>
                                  {opt.amount <= 0
                                    ? "Free"
                                    : formatMoney(opt.amount, opt.currency)}
                                </span>
                              </span>
                              {estimateText && (
                                <span
                                  className={styles.radioCardMeta}
                                  data-testid="shipping-estimate"
                                >
                                  <Truck size={14} aria-hidden="true" />
                                  <span>{estimateText}</span>
                                </span>
                              )}
                              {isPremium && premiumShippingBenefit && (
                                <span
                                  className={styles.radioCardBenefit}
                                  data-testid="shipping-premium-benefit"
                                >
                                  {premiumShippingBenefit}
                                </span>
                              )}
                            </span>
                          </label>
                        )
                      })}
                    </div>
                  </fieldset>
                )}

                <div className={styles.stepActions}>
                  <Button
                    type="submit"
                    variant="primary"
                    size="lg"
                    loading={step2Busy}
                    disabled={session.shipping_options.length === 0}
                    data-testid="step2-continue"
                  >
                    Continue to payment
                  </Button>
                </div>
              </form>
            )}
          </section>

          {/* STEP 3: PAYMENT & REVIEW */}
          <section
            className={styles.stepCard}
            aria-labelledby="step-3-heading"
            data-testid="checkout-step-3"
          >
            <div className={styles.stepHeader}>
              <div className={styles.stepTitleGroup}>
                <span className={styles.stepNumber} aria-hidden="true">
                  3
                </span>
                <h2
                  id="step-3-heading"
                  ref={step3HeadingRef}
                  tabIndex={-1}
                  className={styles.stepTitle}
                >
                  Payment and review
                </h2>
              </div>
            </div>

            {activeStep < 3 ? (
              <p className={styles.stepHint}>
                Complete contact, shipping, and delivery to review and place your order.
              </p>
            ) : (
              <form onSubmit={handlePlaceOrder} className={styles.stepForm} noValidate>
                <fieldset className={styles.fieldset}>
                  <legend className={styles.legend}>Payment method</legend>
                  <div className={styles.radioGroup}>
                    {session.payment_providers.map((provider) => {
                      const checked = selectedProviderId === provider.id
                      const displayLabel = isProduction
                        ? provider.label.replace(/\s*\(manual-test\)/gi, "")
                        : provider.label
                      return (
                        <label
                          key={provider.id}
                          className={`${styles.radioCard} ${
                            checked ? styles.radioCardSelected : ""
                          }`}
                          data-testid={`payment-provider-${provider.code}`}
                        >
                          <input
                            type="radio"
                            name="payment_provider"
                            value={provider.id}
                            checked={checked}
                            onChange={() => void handleSelectProvider(provider.id)}
                            className={styles.radioInput}
                          />
                          <span className={styles.radioCardBody}>
                            <span className={styles.radioCardTitle}>{displayLabel}</span>
                            <span className={styles.radioCardBenefit}>{provider.description}</span>
                          </span>
                        </label>
                      )
                    })}
                  </div>
                </fieldset>

                {finishingReturn && (
                  <p className={styles.stripeStatus} role="status" data-testid="payment-finishing">
                    Payment approved. Creating your order, please keep this page open.
                  </p>
                )}

                {chosenProvider?.code === "stripe" && clientPayment?.provider === "stripe" && (
                  <StripePaymentFields
                    key={clientPayment.client_secret}
                    ref={stripeHandleRef}
                    clientSecret={clientPayment.client_secret}
                    publishableKey={clientPayment.publishable_key}
                  />
                )}

                <div className={styles.securityNote}>
                  <ShieldCheck size={16} aria-hidden="true" />
                  <span>
                    Encrypted payment. You are charged only when your order is created.
                  </span>
                </div>

                <div className={styles.reviewBox} data-testid="checkout-review-box">
                  <h3 className={styles.reviewHeading}>Review before placing order</h3>
                  <dl className={styles.reviewGrid}>
                    <div>
                      <dt>Contact</dt>
                      <dd>{form.email}</dd>
                    </div>
                    <div>
                      <dt>Ship to</dt>
                      <dd>
                        {form.first_name} {form.last_name}, {form.address_1}
                        {form.address_2 ? `, ${form.address_2}` : ""}, {form.city}, {form.province}{" "}
                        {form.postal_code}
                      </dd>
                    </div>
                    <div>
                      <dt>Delivery</dt>
                      <dd>
                        {chosenShippingOption?.name || "Standard US Shipping"}
                        {chosenEstimateText ? ` (${chosenEstimateText})` : ""}
                      </dd>
                    </div>
                    <div>
                      <dt>Payment</dt>
                      <dd>
                        {chosenProvider
                          ? isProduction
                            ? chosenProvider.label.replace(/\s*\(manual-test\)/gi, "")
                            : chosenProvider.label
                          : "Selected payment method"}
                      </dd>
                    </div>
                  </dl>
                </div>

                {(session.site_statements.returns || session.site_statements.delivery_note) && (
                  <div className={styles.policyBox}>
                    {session.site_statements.returns && (
                      <p>{session.site_statements.returns.text}</p>
                    )}
                    {session.site_statements.delivery_note && (
                      <p>{session.site_statements.delivery_note.text}</p>
                    )}
                  </div>
                )}

                {/* Beside the button: on a phone the top of this step is off screen when it is tapped. */}
                {placeError && (
                  <p className={styles.formAlert} role="alert" data-testid="checkout-place-error">
                    {placeError}
                  </p>
                )}
                <div className={styles.stepActions}>
                  <Button
                    type="submit"
                    variant="primary"
                    size="lg"
                    fullWidth
                    loading={placeBusy || finishingReturn}
                    disabled={paymentInitBusy}
                    data-testid="place-order-btn"
                  >
                    {chosenProvider?.code === "paypal" ? "Continue to PayPal" : "Place order"} (
                    {formatMoney(session.totals.total, session.currency)})
                  </Button>
                </div>
              </form>
            )}
          </section>
          <p className={styles.securityNote}>
            <span>
              Need help with your order?{" "}
              <Link href="/support" data-testid="need-help-link">
                Contact support
              </Link>
            </span>
          </p>
        </div>

        <CheckoutSummary
          cart={initialCart}
          session={session}
          onSessionUpdate={handleSummaryUpdate}
          mode="desktop"
        />
      </div>
    </div>
  )
}
