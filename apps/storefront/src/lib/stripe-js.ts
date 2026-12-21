/** The part of Stripe.js this shop uses. Loaded from Stripe, as their terms require. */
export interface StripeError {
  type?: string
  code?: string
  message?: string
}

export interface StripePaymentElement {
  mount: (target: HTMLElement) => void
  unmount: () => void
  destroy: () => void
  on: (event: "ready" | "change" | "loaderror", handler: (e?: unknown) => void) => void
}

export interface StripeElements {
  create: (type: "payment", options?: Record<string, unknown>) => StripePaymentElement
  submit: () => Promise<{ error?: StripeError }>
}

export interface StripeIntent {
  id: string
  status: string
}

export interface StripeInstance {
  elements: (options: Record<string, unknown>) => StripeElements
  confirmPayment: (options: Record<string, unknown>) => Promise<{
    error?: StripeError
    paymentIntent?: StripeIntent
  }>
  retrievePaymentIntent: (
    clientSecret: string
  ) => Promise<{ error?: StripeError; paymentIntent?: StripeIntent }>
}

declare global {
  interface Window {
    Stripe?: (publishableKey: string) => StripeInstance
  }
}

export const STRIPE_JS_URL = "https://js.stripe.com/v3/"
const LOAD_TIMEOUT_MS = 20_000

let loading: Promise<void> | null = null

function loadScript(): Promise<void> {
  if (window.Stripe) return Promise.resolve()
  if (loading) return loading
  loading = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script")
    const timer = window.setTimeout(() => fail(), LOAD_TIMEOUT_MS)
    function fail() {
      window.clearTimeout(timer)
      script.remove()
      // Forget the failure so "Try again" really tries again.
      loading = null
      reject(new Error("Stripe.js did not load."))
    }
    script.src = STRIPE_JS_URL
    script.async = true
    script.onload = () => {
      window.clearTimeout(timer)
      if (window.Stripe) resolve()
      else fail()
    }
    script.onerror = fail
    document.head.appendChild(script)
  })
  return loading
}

export async function getStripe(publishableKey: string): Promise<StripeInstance> {
  await loadScript()
  if (!window.Stripe) throw new Error("Stripe.js is not available.")
  return window.Stripe(publishableKey)
}

/** Intent states where the shopper's part is done and the order can be created. */
export function isApprovedIntentStatus(status: string | undefined): boolean {
  return status === "requires_capture" || status === "succeeded" || status === "processing"
}
