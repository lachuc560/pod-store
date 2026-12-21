"use client"

import { useEffect, useState } from "react"
import styles from "./IconButton.module.css"

const STORAGE_KEY = "pod_store_wishlist"
const SYNC_EVENT = "pod-wishlist-updated"

function readIds(): string[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || "[]")
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []
  } catch {
    return []
  }
}

export interface WishlistButtonProps {
  productId: string
  productTitle: string
  className?: string
}

export function WishlistButton({ productId, productTitle, className }: WishlistButtonProps) {
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    const sync = () => setSaved(readIds().includes(productId))
    sync()
    window.addEventListener(SYNC_EVENT, sync)
    window.addEventListener("storage", sync)
    return () => {
      window.removeEventListener(SYNC_EVENT, sync)
      window.removeEventListener("storage", sync)
    }
  }, [productId])

  function handleToggle() {
    const cur = readIds()
    const next = cur.includes(productId)
      ? cur.filter((id) => id !== productId)
      : [...cur, productId]
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
      window.dispatchEvent(new CustomEvent(SYNC_EVENT))
    } catch {
      // ignore storage errors
    }
    setSaved(next.includes(productId))

    if (document.documentElement.dataset.signedIn === "1") {
      void fetch("/api/account/wishlist", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "replace", ids: next }),
      }).catch(() => undefined)
    }
  }

  return (
    <button
      type="button"
      aria-label={saved ? `Remove ${productTitle} from saved items` : `Save ${productTitle}`}
      aria-pressed={saved}
      data-selected={saved ? "true" : undefined}
      data-testid="wishlist-button"
      onClick={handleToggle}
      className={[
        styles.iconButton,
        styles.secondary,
        styles.sm,
        saved ? styles.selected : "",
        className || "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <svg
        width={16}
        height={16}
        viewBox="0 0 24 24"
        fill={saved ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
      </svg>
    </button>
  )
}
