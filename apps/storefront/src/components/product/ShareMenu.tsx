"use client"

import { Mail, Share2 } from "lucide-react"
import { useEffect, useId, useRef, useState } from "react"
import iconStyles from "@/ui/IconButton.module.css"
import { ShareCopyButton } from "./ShareCopyButton"
import styles from "./ShareMenu.module.css"

export interface ShareMenuProps {
  title: string
  canonicalUrl: string
  imageUrl: string | null
  className?: string
}

export function buildShareLinks({
  title,
  canonicalUrl,
  imageUrl,
}: Pick<ShareMenuProps, "title" | "canonicalUrl" | "imageUrl">) {
  const encodedUrl = encodeURIComponent(canonicalUrl)
  const encodedTitle = encodeURIComponent(title)
  const encodedMedia = imageUrl ? encodeURIComponent(imageUrl) : ""
  return {
    mail: `mailto:?subject=${encodedTitle}&body=${encodeURIComponent(`Take a look at ${title}: ${canonicalUrl}`)}`,
    facebook: `https://www.facebook.com/sharer/sharer.php?u=${encodedUrl}`,
    pinterest: `https://pinterest.com/pin/create/button/?url=${encodedUrl}${encodedMedia ? `&media=${encodedMedia}` : ""}&description=${encodedTitle}`,
    x: `https://twitter.com/intent/tweet?url=${encodedUrl}&text=${encodedTitle}`,
  }
}

/**
 * Share control that sits next to the wishlist heart beside the buy button on every width.
 * An icon button the same size as the heart opens a small menu of share targets plus
 * "Copy link". Escape or a click outside closes it and returns focus to the trigger.
 */
export function ShareMenu({ title, canonicalUrl, imageUrl, className }: ShareMenuProps) {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const links = buildShareLinks({ title, canonicalUrl, imageUrl })

  useEffect(() => {
    if (!open) return
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    function onPointerDown(e: MouseEvent) {
      if (wrapRef.current && e.target instanceof Node && !wrapRef.current.contains(e.target)) {
        setOpen(false)
      }
    }
    document.addEventListener("keydown", onKeyDown)
    document.addEventListener("mousedown", onPointerDown)
    return () => {
      document.removeEventListener("keydown", onKeyDown)
      document.removeEventListener("mousedown", onPointerDown)
    }
  }, [open])

  return (
    <div className={[styles.wrap, className || ""].filter(Boolean).join(" ")} ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className={[iconStyles.iconButton, iconStyles.secondary, iconStyles.sm, styles.trigger]
          .filter(Boolean)
          .join(" ")}
        aria-label="Share this product"
        aria-expanded={open}
        aria-controls={panelId}
        data-testid="share-menu-trigger"
        onClick={() => setOpen((v) => !v)}
      >
        <Share2 size={16} aria-hidden="true" />
      </button>
      <div
        id={panelId}
        className={styles.panel}
        hidden={!open}
        role="group"
        aria-label="Share this product"
        data-testid="share-bar"
      >
        <a href={links.mail} className={styles.item} data-testid="share-mail">
          <Mail size={14} aria-hidden="true" />
          <span>Email</span>
        </a>
        <a
          href={links.facebook}
          target="_blank"
          rel="noopener noreferrer"
          className={styles.item}
          data-testid="share-facebook"
        >
          Facebook
        </a>
        <a
          href={links.pinterest}
          target="_blank"
          rel="noopener noreferrer"
          className={styles.item}
          data-testid="share-pinterest"
        >
          Pinterest
        </a>
        <a
          href={links.x}
          target="_blank"
          rel="noopener noreferrer"
          className={styles.item}
          data-testid="share-x"
        >
          X
        </a>
        <ShareCopyButton url={canonicalUrl} className={styles.item} />
      </div>
    </div>
  )
}
