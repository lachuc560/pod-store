"use client"

import { useEffect, useRef, useState } from "react"
import type { EmailPreferenceResult } from "@/lib/email-links-server"
import { Button, LinkButton } from "@/ui"
import styles from "./page.module.css"

type View = "confirm" | "subscribe" | "unsubscribed" | "resubscribed" | "invalid" | "expired"

const COPY: Record<View, { heading: string; body: string }> = {
  confirm: {
    heading: "Unsubscribe from our emails?",
    body: "You will stop getting news, gift ideas and cart reminders. Emails about orders you place will still arrive.",
  },
  subscribe: {
    heading: "Get our emails again?",
    body: "We will send news, gift ideas and cart reminders to this address. You can unsubscribe any time.",
  },
  unsubscribed: {
    heading: "You are unsubscribed",
    body: "We will not send you marketing email. Emails about orders you place will still arrive.",
  },
  resubscribed: {
    heading: "You are subscribed again",
    body: "You will get our news and gift ideas by email. You can unsubscribe any time.",
  },
  invalid: {
    heading: "This link does not work",
    body: "Part of the address may be missing. Open the Unsubscribe link in the email again, or contact us and we will take you off the list.",
  },
  expired: {
    heading: "This link has expired",
    body: "Use the Unsubscribe link in a more recent email, or contact us and we will take you off the list.",
  },
}

export function UnsubscribeClient({
  token,
  link,
  asksToSubscribe = false,
}: {
  token: string
  link: EmailPreferenceResult
  asksToSubscribe?: boolean
}) {
  // If the link could not be checked just now, still offer the button; it is checked on click.
  const [view, setView] = useState<View>(
    link === "invalid" || link === "expired" ? link : asksToSubscribe ? "subscribe" : "confirm"
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const firstRender = useRef(true)

  // Moves screen readers and keyboard users to the outcome.
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false
      return
    }
    headingRef.current?.focus()
  }, [view])

  async function apply(action: "unsubscribe" | "resubscribe") {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch("/api/newsletter/preferences", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, action }),
      })
      const json = (await res.json().catch(() => ({}))) as { result?: EmailPreferenceResult }
      if (res.ok && json.result === "ok") {
        setView(action === "unsubscribe" ? "unsubscribed" : "resubscribed")
      } else if (json.result === "invalid" || json.result === "expired") {
        setView(json.result)
      } else {
        setError("We could not save that just now. Please try again in a minute.")
      }
    } catch {
      setError("We could not reach the store. Check your connection and try again.")
    } finally {
      setBusy(false)
    }
  }

  const copy = COPY[view]
  return (
    <div className={styles.page} data-testid="unsubscribe-page" data-view={view}>
      <h1 ref={headingRef} tabIndex={-1} className={styles.heading}>
        {copy.heading}
      </h1>
      <p className={styles.lead}>{copy.body}</p>

      {error && (
        <p className={styles.alert} role="alert">
          {error}
        </p>
      )}

      <div className={styles.actions}>
        {view === "confirm" && (
          <Button size="lg" loading={busy} onClick={() => void apply("unsubscribe")}>
            Unsubscribe
          </Button>
        )}
        {view === "subscribe" && (
          <Button size="lg" loading={busy} onClick={() => void apply("resubscribe")}>
            Yes, subscribe me
          </Button>
        )}
        {view === "unsubscribed" && (
          <Button
            size="lg"
            variant="secondary"
            loading={busy}
            onClick={() => void apply("resubscribe")}
          >
            Subscribe again
          </Button>
        )}
        {(view === "invalid" || view === "expired") && (
          <LinkButton href="/contact" size="lg">
            Contact us
          </LinkButton>
        )}
        <LinkButton href="/" size="lg" variant="ghost">
          {view === "confirm" ? "Keep getting emails" : view === "subscribe" ? "No thanks" : "Back to the shop"}
        </LinkButton>
      </div>
    </div>
  )
}
