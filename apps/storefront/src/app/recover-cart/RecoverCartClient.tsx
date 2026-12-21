"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import type { RecoverySkippedLine } from "@/lib/email-links-server"
import { Button, LinkButton } from "@/ui"
import styles from "./page.module.css"

type View =
  | { name: "loading" }
  | { name: "confirm"; count: number }
  | { name: "partial"; skipped: RecoverySkippedLine[] }
  | { name: "invalid" | "expired" | "unavailable" | "error" }

const MESSAGES = {
  invalid: {
    heading: "This link does not work",
    body: "Part of the address may be missing. Open the link in the email again.",
  },
  expired: {
    heading: "This link has expired",
    body: "Cart links work for a limited time. You can still find everything in the shop.",
  },
  unavailable: {
    heading: "This cart is no longer available",
    body: "It may have been checked out already, or its items have changed.",
  },
  error: {
    heading: "We could not open your cart",
    body: "Something went wrong on our side. Please try again in a minute.",
  },
} as const

export function RecoverCartClient({ token }: { token: string }) {
  const [view, setView] = useState<View>(token ? { name: "loading" } : { name: "invalid" })
  const [busy, setBusy] = useState(false)
  const started = useRef(false)

  const open = useCallback(
    async (replace: boolean) => {
      setBusy(true)
      try {
        const res = await fetch("/api/cart/recover", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token, ...(replace ? { replace: true } : {}) }),
        })
        const json = (await res.json().catch(() => ({}))) as {
          status?: string
          current_count?: number
          skipped?: RecoverySkippedLine[]
        }
        if (json.status === "confirm") {
          setView({ name: "confirm", count: Number(json.current_count || 0) })
        } else if (json.status === "restored" && json.skipped && json.skipped.length > 0) {
          setView({ name: "partial", skipped: json.skipped })
        } else if (json.status === "restored" || json.status === "current") {
          // A full load, so the header and cart page read the new cart cookie.
          window.location.replace("/cart")
          return
        } else if (
          json.status === "invalid" ||
          json.status === "expired" ||
          json.status === "unavailable"
        ) {
          setView({ name: json.status })
        } else {
          setView({ name: "error" })
        }
      } catch {
        setView({ name: "error" })
      }
      setBusy(false)
    },
    [token]
  )

  useEffect(() => {
    if (!token || started.current) return
    started.current = true
    void open(false)
  }, [token, open])

  if (view.name === "loading") {
    return (
      <div className={styles.page} data-testid="recover-cart" data-view="loading">
        <h1 className={styles.heading}>Opening your cart</h1>
        <p className={styles.lead} role="status">
          One moment while we get your items.
        </p>
        <noscript>
          <p className={styles.alert}>This page needs JavaScript to open your cart.</p>
        </noscript>
      </div>
    )
  }

  if (view.name === "confirm") {
    return (
      <div className={styles.page} data-testid="recover-cart" data-view="confirm">
        <h1 className={styles.heading}>Which cart do you want?</h1>
        <p className={styles.lead} role="status">
          You already have {view.count} {view.count === 1 ? "item" : "items"} in a cart on this
          device. Opening the saved cart replaces it.
        </p>
        <div className={styles.actions}>
          <Button size="lg" loading={busy} onClick={() => void open(true)}>
            Open the saved cart
          </Button>
          <LinkButton href="/cart" size="lg" variant="secondary">
            Keep my current cart
          </LinkButton>
        </div>
      </div>
    )
  }

  if (view.name === "partial") {
    const photos = view.skipped.filter((s) => s.reason === "photo")
    const gone = view.skipped.filter((s) => s.reason === "unavailable")
    return (
      <div className={styles.page} data-testid="recover-cart" data-view="partial">
        <h1 className={styles.heading}>Some items need your attention</h1>
        {photos.length > 0 && (
          <>
            <p className={styles.lead} role="status">
              These use a photo you uploaded. Photos stay private to the device they were added
              on, so please add these items again:
            </p>
            <ul className={styles.list}>
              {photos.map((s, i) => (
                <li key={`${s.title}-${i}`}>{s.title}</li>
              ))}
            </ul>
          </>
        )}
        {gone.length > 0 && (
          <>
            <p className={styles.lead} role="status">
              These have changed or are no longer sold, so we could not add them:
            </p>
            <ul className={styles.list}>
              {gone.map((s, i) => (
                <li key={`${s.title}-${i}`}>{s.title}</li>
              ))}
            </ul>
          </>
        )}
        <div className={styles.actions}>
          <LinkButton href="/cart" size="lg">
            Go to your cart
          </LinkButton>
          <LinkButton href="/" size="lg" variant="ghost">
            Browse the shop
          </LinkButton>
        </div>
      </div>
    )
  }

  const copy = MESSAGES[view.name]
  return (
    <div className={styles.page} data-testid="recover-cart" data-view={view.name}>
      <h1 className={styles.heading}>{copy.heading}</h1>
      <p className={styles.lead} role="alert">
        {copy.body}
      </p>
      <div className={styles.actions}>
        {view.name === "error" ? (
          <Button size="lg" loading={busy} onClick={() => void open(false)}>
            Try again
          </Button>
        ) : (
          <LinkButton href="/" size="lg">
            Browse the shop
          </LinkButton>
        )}
      </div>
    </div>
  )
}
