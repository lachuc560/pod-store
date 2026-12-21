"use client"

import { usePathname } from "next/navigation"
import { useEffect, useState } from "react"
import {
  emitAnalyticsEvent,
  readStoredConsent,
  saveConsent,
  subscribeConsentChange,
  type AnalyticsConsent,
} from "@/lib/analytics-client"
import styles from "./ConsentBanner.module.css"

/**
 * N20: Product, checkout, order confirmation, and order tracking pages keep the
 * cookie notice below the content flow so it never covers the buy bar,
 * the "Place order" button, or the status timeline.
 */
export function isBelowContentFlowPath(pathname: string | null | undefined): boolean {
  if (!pathname) return false
  if (pathname === "/checkout" || pathname.startsWith("/checkout/")) return true
  if (pathname === "/order" || pathname.startsWith("/order/")) return true
  if (pathname === "/track-order" || pathname.startsWith("/track-order/")) return true
  if (/-p[a-zA-Z0-9_]+$/.test(pathname)) return true
  return false
}

export function ConsentBanner() {
  const pathname = usePathname()
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const stored = readStoredConsent()
    setVisible(!stored)
    return subscribeConsentChange(() => {
      setVisible(false)
    })
  }, [pathname])

  useEffect(() => {
    if (!pathname) return
    const query =
      typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("q") : null
    if (pathname === "/search" && query && query.trim().length > 0) {
      emitAnalyticsEvent({
        event_name: "search",
        path: pathname,
        metadata: { query: query.trim().slice(0, 80) },
      })
      return
    }
    emitAnalyticsEvent({
      event_name: "page_view",
      path: pathname,
    })
  }, [pathname])

  if (!visible) return null

  function choose(choice: AnalyticsConsent) {
    saveConsent(choice)
    setVisible(false)
    if (choice === "all") {
      emitAnalyticsEvent({
        event_name: "page_view",
        path: window.location.pathname,
      })
    }
  }

  const inlineFlow = isBelowContentFlowPath(pathname)

  return (
    <div
      className={inlineFlow ? styles.bannerWrapInline : styles.bannerWrap}
      data-placement={inlineFlow ? "below-flow" : "fixed-bottom"}
    >
      <aside
        className={styles.banner}
        role="region"
        aria-label="Cookie and analytics preferences"
        data-testid="consent-banner"
      >
        <p className={styles.copy}>
          Essential cookies on; analytics off until accepted.{" "}
          <a href="/privacy" className={styles.policyLink}>
            Privacy
          </a>
        </p>
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.btnSecondary}
            onClick={() => choose("essential")}
            data-testid="consent-essential"
          >
            Essential only
          </button>
          <button
            type="button"
            className={styles.btnPrimary}
            onClick={() => choose("all")}
            data-testid="consent-accept"
          >
            Accept analytics
          </button>
        </div>
      </aside>
    </div>
  )
}
