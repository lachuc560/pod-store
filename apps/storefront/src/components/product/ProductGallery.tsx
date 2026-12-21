"use client"

import { ChevronLeft, ChevronRight, Expand, X } from "lucide-react"
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react"
import { IconButton } from "@/ui/IconButton"
import { StoreImage } from "@/ui/StoreImage"
import styles from "./ProductGallery.module.css"

export interface ProductGallerySlide {
  id: string
  url: string
  alt: string
  kind?: string
}

export interface ProductGalleryProps {
  title: string
  images?: string[]
  slides?: ProductGallerySlide[]
}

export function ProductGallery({ title, images = [], slides }: ProductGalleryProps) {
  const normalizedSlides = useMemo<ProductGallerySlide[]>(() => {
    const out: ProductGallerySlide[] = []
    const seen = new Set<string>()
    const raw: ProductGallerySlide[] =
      slides && slides.length > 0
        ? slides
        : images.filter(Boolean).map((url, idx) => ({
            id: `img-${idx}`,
            url,
            alt: `${title}, view ${idx + 1}`,
          }))
    for (const s of raw) {
      if (!s.url || seen.has(s.url)) continue
      seen.add(s.url)
      out.push(s)
    }
    return out
  }, [slides, images, title])

  const [activeIndex, setActiveIndex] = useState(0)
  const [zoomOpen, setZoomOpen] = useState(false)
  const trackRef = useRef<HTMLDivElement>(null)
  const zoomTriggerRef = useRef<HTMLButtonElement>(null)
  const dialogTitleId = useId()

  const safeIndex = Math.min(activeIndex, Math.max(0, normalizedSlides.length - 1))
  const current = normalizedSlides[safeIndex] || null

  const goToIndex = useCallback(
    (nextIndex: number) => {
      if (normalizedSlides.length === 0) return
      const wrapped =
        ((nextIndex % normalizedSlides.length) + normalizedSlides.length) %
        normalizedSlides.length
      setActiveIndex(wrapped)
      const track = trackRef.current
      if (track) {
        track.scrollTo({
          left: wrapped * track.clientWidth,
          behavior: "smooth",
        })
      }
    },
    [normalizedSlides.length]
  )

  const goPrev = useCallback(() => {
    if (normalizedSlides.length <= 1) return
    goToIndex(safeIndex - 1)
  }, [normalizedSlides.length, goToIndex, safeIndex])

  const goNext = useCallback(() => {
    if (normalizedSlides.length <= 1) return
    goToIndex(safeIndex + 1)
  }, [normalizedSlides.length, goToIndex, safeIndex])

  useEffect(() => {
    if (!zoomOpen) return
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setZoomOpen(false)
        zoomTriggerRef.current?.focus()
      }
      if (e.key === "ArrowLeft") goPrev()
      if (e.key === "ArrowRight") goNext()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [zoomOpen, goPrev, goNext])

  function handleTrackScroll() {
    const track = trackRef.current
    if (!track || track.clientWidth <= 0) return
    const idx = Math.round(track.scrollLeft / track.clientWidth)
    if (idx >= 0 && idx < normalizedSlides.length && idx !== activeIndex) {
      setActiveIndex(idx)
    }
  }

  return (
    <div
      className={styles.gallery}
      data-testid="product-gallery"
      onKeyDown={(e) => {
        if (zoomOpen) return
        if (e.key === "ArrowLeft") {
          e.preventDefault()
          goPrev()
        } else if (e.key === "ArrowRight") {
          e.preventDefault()
          goNext()
        }
      }}
    >
      <div className={styles.mainWrap}>
        {normalizedSlides.length > 0 ? (
          <div
            ref={trackRef}
            className={styles.snapTrack}
            tabIndex={0}
            role="region"
            aria-label={`${title} image gallery`}
            onScroll={handleTrackScroll}
            data-testid="gallery-snap-track"
          >
            {normalizedSlides.map((slide, idx) => (
              <div key={slide.id} className={styles.snapSlide}>
                <StoreImage
                  src={slide.url}
                  alt={slide.alt || `${title}, photo ${idx + 1} of ${normalizedSlides.length}`}
                  width={800}
                  height={800}
                  sizes="(max-width: 989px) 94vw, 600px"
                  priority={idx === 0}
                  className={styles.mainImage}
                />
              </div>
            ))}
          </div>
        ) : (
          <div className={styles.fallback}>{title}</div>
        )}

        {normalizedSlides.length > 1 && (
          <span className={styles.counter} data-testid="gallery-counter" aria-live="polite">
            {safeIndex + 1} / {normalizedSlides.length}
          </span>
        )}

        {normalizedSlides.length > 1 && (
          <>
            <button
              type="button"
              className={[styles.navBtn, styles.prevBtn].join(" ")}
              aria-label="Previous product photo"
              data-testid="gallery-prev"
              onClick={goPrev}
            >
              <ChevronLeft size={20} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={[styles.navBtn, styles.nextBtn].join(" ")}
              aria-label="Next product photo"
              data-testid="gallery-next"
              onClick={goNext}
            >
              <ChevronRight size={20} aria-hidden="true" />
            </button>
          </>
        )}

        {current && (
          <button
            ref={zoomTriggerRef}
            type="button"
            className={styles.zoomBtn}
            onClick={() => setZoomOpen(true)}
            aria-label="Zoom product photo"
            data-testid="gallery-zoom-open"
          >
            <Expand size={16} aria-hidden="true" />
            <span>Zoom</span>
          </button>
        )}
      </div>

      {normalizedSlides.length > 1 && (
        <div className={styles.thumbs} role="group" aria-label="Product photo thumbnails">
          {normalizedSlides.map((slide, idx) => (
            <button
              key={slide.id}
              type="button"
              className={[styles.thumbBtn, idx === safeIndex ? styles.thumbBtnActive : ""]
                .filter(Boolean)
                .join(" ")}
              aria-label={`Show product photo ${idx + 1} of ${normalizedSlides.length}`}
              aria-pressed={idx === safeIndex}
              onClick={() => goToIndex(idx)}
            >
              <StoreImage
                src={slide.url}
                alt={slide.alt || `${title} thumbnail ${idx + 1}`}
                width={96}
                height={96}
                className={styles.thumbImg}
              />
            </button>
          ))}
        </div>
      )}

      {zoomOpen && current && (
        <div
          className={styles.zoomBackdrop}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setZoomOpen(false)
              zoomTriggerRef.current?.focus()
            }
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby={dialogTitleId}
            className={styles.zoomDialog}
            data-testid="gallery-zoom-dialog"
          >
            <div className={styles.zoomHead}>
              <h2 id={dialogTitleId} className={styles.zoomTitle}>
                {title}{" "}
                {normalizedSlides.length > 1
                  ? `(${safeIndex + 1} / ${normalizedSlides.length})`
                  : ""}
              </h2>
              <IconButton
                label="Close zoomed photo"
                variant="ghost"
                onClick={() => {
                  setZoomOpen(false)
                  zoomTriggerRef.current?.focus()
                }}
              >
                <X size={20} aria-hidden="true" />
              </IconButton>
            </div>
            <div className={styles.zoomBody}>
              <StoreImage
                src={current.url}
                alt={current.alt || `${title}, zoomed view`}
                width={1000}
                height={1000}
                className={styles.zoomImage}
              />
              {normalizedSlides.length > 1 && (
                <div className={styles.zoomControls}>
                  <button
                    type="button"
                    className={styles.zoomNavBtn}
                    onClick={goPrev}
                    aria-label="Previous zoomed photo"
                  >
                    <ChevronLeft size={18} aria-hidden="true" />
                    <span>Previous</span>
                  </button>
                  <button
                    type="button"
                    className={styles.zoomNavBtn}
                    onClick={goNext}
                    aria-label="Next zoomed photo"
                  >
                    <span>Next</span>
                    <ChevronRight size={18} aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
