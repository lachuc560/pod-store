"use client"

import { CheckCircle2, X, XCircle } from "lucide-react"
import { useEffect, useId } from "react"
import { IconButton } from "@/ui/IconButton"
import styles from "./PhotoGuidelinesDialog.module.css"

export interface PhotoGuidelinesDialogProps {
  open: boolean
  onClose: () => void
  minWidthPx?: number
  minHeightPx?: number
}

export function PhotoGuidelinesDialog({
  open,
  onClose,
  minWidthPx = 1200,
  minHeightPx = 1200,
}: PhotoGuidelinesDialogProps) {
  const titleId = useId()

  useEffect(() => {
    if (!open) return
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [open, onClose])

  if (!open) return null

  return (
    <div
      className={styles.backdrop}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={styles.dialog}
        data-testid="photo-guidelines-dialog"
      >
        <div className={styles.head}>
          <h2 id={titleId} className={styles.title}>
            Photo upload guidelines
          </h2>
          <IconButton label="Close photo guidelines" variant="ghost" onClick={onClose}>
            <X size={20} aria-hidden="true" />
          </IconButton>
        </div>

        <div className={styles.body}>
          <p className={styles.lead}>
            Upload a sharp, original JPEG or PNG image at least{" "}
            <strong>
              {minWidthPx} x {minHeightPx} pixels
            </strong>{" "}
            so fine details stay crisp in print.
          </p>

          <div className={styles.diagramGrid}>
            <div className={styles.diagramCard}>
              <div className={styles.diagramArt} aria-hidden="true">
                <svg viewBox="0 0 180 120" width="180" height="120" className={styles.svgGood}>
                  <rect x="8" y="8" width="164" height="104" rx="8" fill="none" stroke="currentColor" strokeWidth="2" />
                  <rect x="24" y="20" width="132" height="80" rx="4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="4 4" />
                  <circle cx="90" cy="48" r="14" fill="none" stroke="currentColor" strokeWidth="2" />
                  <path d="M56 90 C62 70, 118 70, 124 90" fill="none" stroke="currentColor" strokeWidth="2" />
                  <circle cx="144" cy="26" r="6" fill="currentColor" />
                </svg>
              </div>
              <p className={styles.diagramTitleGood}>
                <CheckCircle2 size={16} aria-hidden="true" />
                <span>Good photo</span>
              </p>
              <ul className={styles.diagramList}>
                <li>Even daylight with clear detail and no harsh shadows</li>
                <li>Subject centred with breathing room around the edges</li>
                <li>Original camera file (at least {minWidthPx} px on the shortest side)</li>
              </ul>
            </div>

            <div className={styles.diagramCard}>
              <div className={styles.diagramArt} aria-hidden="true">
                <svg viewBox="0 0 180 120" width="180" height="120" className={styles.svgPoor}>
                  <rect x="8" y="8" width="164" height="104" rx="8" fill="none" stroke="currentColor" strokeWidth="2" />
                  <circle cx="146" cy="30" r="16" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="3 3" />
                  <path d="M122 86 C130 62, 162 62, 170 86" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="3 3" />
                  <line x1="22" y1="22" x2="158" y2="98" stroke="currentColor" strokeWidth="2" />
                </svg>
              </div>
              <p className={styles.diagramTitlePoor}>
                <XCircle size={16} aria-hidden="true" />
                <span>Avoid</span>
              </p>
              <ul className={styles.diagramList}>
                <li>Screenshots, heavily cropped thumbnails, or low-light blur</li>
                <li>Important details touching the very edge of the frame</li>
                <li>Watermarks, text overlays, or heavy color filters</li>
              </ul>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
