"use client"

export type AnalyticsConsent = "essential" | "all"

const CONSENT_STORAGE_KEY = "pod_analytics_consent"
const CONSENT_EVENT = "pod-consent-change"

export function readStoredConsent(): AnalyticsConsent | null {
  if (typeof window === "undefined") return null
  try {
    const val = window.localStorage.getItem(CONSENT_STORAGE_KEY)
    if (val === "essential" || val === "all") return val
  } catch {
    // Fallback to cookie below
  }
  try {
    const match = document.cookie.match(/(?:^|;\s*)pod_consent=(essential|all)(?:;|$)/)
    if (match && (match[1] === "essential" || match[1] === "all")) {
      return match[1]
    }
  } catch {
    // Cookie unavailable
  }
  return null
}

export function getEffectiveConsent(): AnalyticsConsent {
  return readStoredConsent() ?? "essential"
}

export function saveConsent(choice: AnalyticsConsent): void {
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem(CONSENT_STORAGE_KEY, choice)
    document.cookie = `pod_consent=${choice}; Path=/; Max-Age=${60 * 60 * 24 * 180}; SameSite=Lax`
  } catch {
    // Storage unavailable
  }
  window.dispatchEvent(new CustomEvent(CONSENT_EVENT, { detail: choice }))
}

export function subscribeConsentChange(cb: (choice: AnalyticsConsent) => void): () => void {
  if (typeof window === "undefined") return () => {}
  const handler = (e: Event) => {
    const detail = (e as CustomEvent<AnalyticsConsent>).detail
    if (detail === "essential" || detail === "all") cb(detail)
  }
  window.addEventListener(CONSENT_EVENT, handler)
  return () => window.removeEventListener(CONSENT_EVENT, handler)
}

export interface ClientAnalyticsEvent {
  event_name: "page_view" | "search" | "view_item" | "add_to_cart" | "begin_checkout" | "purchase"
  product_id?: string | null
  product_handle?: string | null
  path?: string | null
  metadata?: Record<string, string | number | boolean>
}

export function emitAnalyticsEvent(
  event: ClientAnalyticsEvent,
  options: { requireAnalyticsConsent?: boolean } = {}
): void {
  if (typeof window === "undefined") return
  const requireConsent = options.requireAnalyticsConsent ?? true
  if (requireConsent && getEffectiveConsent() !== "all") {
    return
  }

  const payload = JSON.stringify({
    event_name: event.event_name,
    product_id: event.product_id ?? null,
    product_handle: event.product_handle ?? null,
    path: event.path ?? window.location.pathname,
    metadata: event.metadata ?? null,
  })

  try {
    void fetch("/api/events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      keepalive: true,
    })
  } catch {
    // Non-blocking first-party telemetry
  }
}
