"use client"

import { X } from "lucide-react"
import { useEffect, useId } from "react"
import { IconButton } from "@/ui/IconButton"
import { StoreImage } from "@/ui/StoreImage"
import styles from "./PersonalisedGalleryZoom.module.css"

export interface PersonalisedGalleryZoomProps {
  title: string
  url: string
  alt: string
  slideNumber: number
  totalSlides: number
  onClose: () => void
  onPrev: () => void
  onNext: () => void
}

export function PersonalisedGalleryZoom({
  title,
  url,
  alt,
  slideNumber,
  totalSlides,
  onClose,
  onPrev,
  onNext,
}: PersonalisedGalleryZoomProps) {
  const titleId = useId()

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose()
      if (e.key === "ArrowLeft") onPrev()
      if (e.key === "ArrowRight") onNext()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [onClose, onPrev, onNext])

  return (
    <div
      className={styles.pzZoomBackdrop}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={styles.pzZoomDialog}
        data-testid="gallery-zoom-dialog"
      >
        <div className={styles.pzZoomHead}>
          <h2 id={titleId} className={styles.pzZoomTitle}>
            {title} ({slideNumber} / {totalSlides})
          </h2>
          <IconButton label="Close zoomed photo" variant="ghost" onClick={onClose}>
            <X size={20} aria-hidden="true" />
          </IconButton>
        </div>
        <div className={styles.pzZoomBody}>
          <StoreImage
            src={url}
            alt={alt}
            width={1000}
            height={1000}
            className={styles.pzZoomImage}
          />
        </div>
      </div>
    </div>
  )
}
