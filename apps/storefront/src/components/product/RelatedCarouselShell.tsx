"use client"

import { useRef, useState, type ReactNode } from "react"

export interface RelatedCarouselClasses {
  carouselSection?: string
  carouselHeader?: string
  sectionHeading?: string
  carouselControls?: string
  carouselCounter?: string
  carouselNavBtn?: string
  carouselTrack?: string
}

export function RelatedCarouselShell({
  pageCount,
  classes = {},
  children,
}: {
  pageCount: number
  classes?: RelatedCarouselClasses
  children: ReactNode
}) {
  const trackRef = useRef<HTMLDivElement>(null)
  const [pageIdx, setPageIdx] = useState(0)

  function scrollToPage(next: number) {
    const clamped = Math.max(0, Math.min(pageCount - 1, next))
    setPageIdx(clamped)
    const el = trackRef.current
    if (el) {
      el.scrollTo({ left: clamped * el.clientWidth, behavior: "smooth" })
    }
  }

  function handleScroll() {
    const el = trackRef.current
    if (!el || el.clientWidth <= 0) return
    const next = Math.round(el.scrollLeft / el.clientWidth)
    if (next !== pageIdx && next >= 0 && next < pageCount) {
      setPageIdx(next)
    }
  }

  return (
    <section
      className={classes.carouselSection}
      aria-labelledby="related-products-heading"
      data-testid="related-products"
    >
      <div className={classes.carouselHeader}>
        <h2 id="related-products-heading" className={classes.sectionHeading}>
          You might love these
        </h2>
        {pageCount > 1 && (
          <div className={classes.carouselControls}>
            <span className={classes.carouselCounter} aria-live="polite">
              {pageIdx + 1} / {pageCount}
            </span>
            <button
              type="button"
              className={classes.carouselNavBtn}
              aria-label="Previous related products"
              disabled={pageIdx <= 0}
              onClick={() => scrollToPage(pageIdx - 1)}
              data-testid="related-carousel-prev"
            >
              <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                <path d="m15 18-6-6 6-6" />
              </svg>
            </button>
            <button
              type="button"
              className={classes.carouselNavBtn}
              aria-label="Next related products"
              disabled={pageIdx >= pageCount - 1}
              onClick={() => scrollToPage(pageIdx + 1)}
              data-testid="related-carousel-next"
            >
              <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                <path d="m9 18 6-6-6-6" />
              </svg>
            </button>
          </div>
        )}
      </div>

      <div
        ref={trackRef}
        className={classes.carouselTrack}
        onScroll={handleScroll}
        data-testid="related-carousel-track"
      >
        {children}
      </div>
    </section>
  )
}
