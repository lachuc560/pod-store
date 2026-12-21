"use client"

import { X } from "lucide-react"
import { type ReactNode, useEffect, useId, useRef } from "react"
import styles from "./Drawer.module.css"
import { IconButton } from "./IconButton"

export interface DrawerProps {
  open: boolean
  onClose: () => void
  title: string
  side?: "left" | "right"
  children: ReactNode
  footer?: ReactNode
  testId?: string
}

export function Drawer({
  open,
  onClose,
  title,
  side = "left",
  children,
  footer,
  testId,
}: DrawerProps) {
  const titleId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!open) return
    previousFocusRef.current = document.activeElement as HTMLElement | null
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = "hidden"

    const focusTimer = setTimeout(() => {
      const closeBtn = panelRef.current?.querySelector<HTMLElement>("button")
      closeBtn?.focus()
    }, 0)

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault()
        onClose()
      }
    }
    document.addEventListener("keydown", onKeyDown)

    return () => {
      clearTimeout(focusTimer)
      document.removeEventListener("keydown", onKeyDown)
      document.body.style.overflow = prevOverflow
      previousFocusRef.current?.focus?.()
    }
  }, [open, onClose])

  if (!open) return null

  return (
    <div
      className={[
        styles.backdrop,
        side === "right" ? styles.backdropRight : styles.backdropLeft,
      ].join(" ")}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={styles.panel}
        data-testid={testId}
      >
        <div className={styles.header}>
          <h2 id={titleId} className={styles.title}>
            {title}
          </h2>
          <IconButton label={`Close ${title}`} variant="ghost" size="md" onClick={onClose}>
            <X size={20} aria-hidden="true" />
          </IconButton>
        </div>
        <div className={styles.body}>{children}</div>
        {footer && <div className={styles.footer}>{footer}</div>}
      </div>
    </div>
  )
}
