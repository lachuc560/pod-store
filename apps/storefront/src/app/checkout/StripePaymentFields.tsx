"use client"

import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react"
import {
  getStripe,
  isApprovedIntentStatus,
  type StripeElements,
  type StripeInstance,
  type StripePaymentElement,
} from "@/lib/stripe-js"
import { Button } from "@/ui/Button"
import styles from "./page.module.css"

/** Only what Stripe does not ask for itself. Gifts ship to other people, so the card's own
    name, country and ZIP come from the card form, never from the delivery address. */
export interface BillingDetails {
  email: string
  phone: string
}

export interface StripePaymentHandle {
  /** Checks the card fields. Returns a message when something needs fixing. */
  validate: () => Promise<string | null>
  /** Authorises the payment. Returns a message when it was not approved. */
  confirm: (billing: BillingDetails) => Promise<string | null>
}

const NOT_READY = "The card form is still loading. Wait a moment and try again."
const DECLINED = "Your card was not approved. Nothing was charged. Try another card."

/** Safely tears down a Stripe Payment Element; Stripe throws if unmounted mid-initialization. */
export function destroyStripePaymentElement(
  payment: Pick<StripePaymentElement, "destroy"> | null | undefined
): void {
  if (!payment) return
  try {
    payment.destroy()
  } catch {
    // Ignore teardown errors when switching away from Stripe before it finishes mounting.
  }
}

/** Stripe draws its fields in an iframe, so it needs our token values, not class names. */
function readAppearance(): Record<string, unknown> {
  const css = getComputedStyle(document.documentElement)
  const token = (name: string) => css.getPropertyValue(name).trim()
  const variables: Record<string, string> = {
    colorPrimary: token("--color-action-primary"),
    colorBackground: token("--color-input-bg"),
    colorText: token("--color-text-primary"),
    colorTextSecondary: token("--color-text-secondary"),
    colorTextPlaceholder: token("--color-input-placeholder"),
    colorDanger: token("--color-text-error"),
    borderRadius: token("--radius-input"),
    fontFamily: getComputedStyle(document.body).fontFamily,
    fontSizeBase: "16px",
  }
  return {
    theme: "stripe",
    variables: Object.fromEntries(Object.entries(variables).filter(([, v]) => v)),
    rules: {
      ".Input": { border: `1px solid ${token("--color-input-border")}`, boxShadow: "none" },
    },
  }
}

export function StripePaymentFields({
  clientSecret,
  publishableKey,
  ref,
}: {
  clientSecret: string
  publishableKey: string
  ref: Ref<StripePaymentHandle>
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const stripeRef = useRef<StripeInstance | null>(null)
  const elementsRef = useRef<StripeElements | null>(null)
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading")
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    let destroy: (() => void) | null = null
    setState("loading")

    getStripe(publishableKey)
      .then((stripe) => {
        if (cancelled || !hostRef.current) return
        const elements = stripe.elements({ clientSecret, appearance: readAppearance(), locale: "en" })
        const payment = elements.create("payment", {
          layout: "tabs",
          fields: { billingDetails: { email: "never", phone: "never" } },
        })
        payment.on("ready", () => !cancelled && setState("ready"))
        payment.on("loaderror", () => !cancelled && setState("failed"))
        payment.mount(hostRef.current)
        stripeRef.current = stripe
        elementsRef.current = elements
        destroy = () => destroyStripePaymentElement(payment)
      })
      .catch(() => !cancelled && setState("failed"))

    return () => {
      cancelled = true
      stripeRef.current = null
      elementsRef.current = null
      destroy?.()
    }
  }, [clientSecret, publishableKey, attempt])

  useImperativeHandle(
    ref,
    () => ({
      async validate() {
        const elements = elementsRef.current
        if (!elements || state !== "ready") return NOT_READY
        const { error } = await elements.submit()
        return error ? error.message || "Check your card details." : null
      },
      async confirm(billing) {
        const stripe = stripeRef.current
        const elements = elementsRef.current
        if (!stripe || !elements) return NOT_READY
        const { error, paymentIntent } = await stripe.confirmPayment({
          elements,
          redirect: "if_required",
          confirmParams: {
            return_url: `${window.location.origin}/checkout?stripe=return`,
            payment_method_data: { billing_details: billing },
          },
        })
        if (error) {
          // A retry after a lost reply: the card was already approved, so carry on.
          if (error.code === "payment_intent_unexpected_state") {
            const current = await stripe.retrievePaymentIntent(clientSecret)
            if (isApprovedIntentStatus(current.paymentIntent?.status)) return null
          }
          return error.message || DECLINED
        }
        return isApprovedIntentStatus(paymentIntent?.status) ? null : DECLINED
      },
    }),
    [clientSecret, state]
  )

  return (
    <div className={styles.stripePanel} data-testid="stripe-panel" data-state={state}>
      {state === "loading" && (
        <p className={styles.stripeStatus} role="status">
          Loading the secure card form
        </p>
      )}
      {state === "failed" && (
        <div className={styles.stripeFailed} role="alert">
          <p>The card form did not load. Check your connection, or turn off blockers for this page.</p>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => setAttempt((n) => n + 1)}
            data-testid="stripe-retry"
          >
            Try again
          </Button>
        </div>
      )}
      <div ref={hostRef} hidden={state === "failed"} data-testid="stripe-element" />
    </div>
  )
}
