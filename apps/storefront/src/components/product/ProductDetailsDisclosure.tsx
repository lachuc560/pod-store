"use client"

import { useEffect, useRef, type ReactNode } from "react"

const DESKTOP_QUERY = "(min-width: 990px)"

/**
 * "Product details" disclosure. Server-rendered closed (phones keep it collapsed); on desktop
 * it opens once on mount so the features table fills the row instead of a lone closed bar.
 * The shopper can still close it; we never re-open it after that.
 */
export function ProductDetailsDisclosure({
  summary,
  className,
  summaryClassName,
  children,
}: {
  summary: ReactNode
  className?: string
  summaryClassName?: string
  children: ReactNode
}) {
  const ref = useRef<HTMLDetailsElement>(null)

  useEffect(() => {
    const el = ref.current
    if (!el || typeof window === "undefined" || typeof window.matchMedia !== "function") return
    if (window.matchMedia(DESKTOP_QUERY).matches) el.open = true
  }, [])

  return (
    <details ref={ref} className={className} data-testid="product-details-accordion">
      <summary className={summaryClassName} data-testid="product-details-summary">
        {summary}
      </summary>
      {children}
    </details>
  )
}
