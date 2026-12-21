"use client"

import { type FormEvent, useEffect, useState } from "react"
import { Button, LinkButton } from "@/ui"
import styles from "./page.module.css"

interface InviteDetails {
  id: string
  product_id: string
  product_handle: string
  product_title: string
  customer_name: string | null
  expires_at: string
}

export function ReviewSubmitClient({ token }: { token: string }) {
  const [status, setStatus] = useState<"loading" | "ready" | "invalid" | "submitted">(
    token ? "loading" : "invalid"
  )
  const [invite, setInvite] = useState<InviteDetails | null>(null)
  const [error, setError] = useState<string | null>(
    token ? null : "Reviews can only be submitted from a post-delivery email link."
  )

  const [rating, setRating] = useState<number>(5)
  const [authorName, setAuthorName] = useState("")
  const [title, setTitle] = useState("")
  const [body, setBody] = useState("")
  const [busy, setBusy] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  useEffect(() => {
    if (!token) return
    let active = true
    void (async () => {
      try {
        const res = await fetch(`/api/reviews/invite?token=${encodeURIComponent(token)}`, {
          cache: "no-store",
        })
        const json = (await res.json()) as {
          valid?: boolean
          invite?: InviteDetails
          error?: string
        }
        if (!active) return
        if (!res.ok || !json.valid || !json.invite) {
          setStatus("invalid")
          setError(json.error || "This review link is invalid or expired.")
          return
        }
        setInvite(json.invite)
        if (json.invite.customer_name) {
          setAuthorName(json.invite.customer_name)
        }
        setStatus("ready")
      } catch {
        if (!active) return
        setStatus("invalid")
        setError("Could not validate this review link right now.")
      }
    })()
    return () => {
      active = false
    }
  }, [token])

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setSubmitError(null)
    setBusy(true)
    try {
      const res = await fetch("/api/reviews/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          rating,
          author_name: authorName,
          title,
          body,
        }),
      })
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string }
      if (!res.ok || !json.ok) {
        setSubmitError(json.error || "Could not submit your review.")
        return
      }
      setStatus("submitted")
    } catch {
      setSubmitError("Network error while submitting your review.")
    } finally {
      setBusy(false)
    }
  }

  if (status === "loading") {
    return (
      <div className={styles.page}>
        <h1 className={styles.heading}>Write a verified review</h1>
        <p className={styles.lead}>Checking your delivery link...</p>
      </div>
    )
  }

  if (status === "invalid") {
    return (
      <div className={styles.page}>
        <h1 className={styles.heading}>Review link unavailable</h1>
        <p className={styles.lead}>{error}</p>
        <div>
          <LinkButton href="/" variant="primary" size="md">
            Back to store
          </LinkButton>
        </div>
      </div>
    )
  }

  if (status === "submitted") {
    return (
      <div className={styles.page}>
        <h1 className={styles.heading}>Thank you for your review</h1>
        <p className={styles.lead}>
          Your verified review for <strong>{invite?.product_title}</strong> has been received and
          will appear on the product page after moderation.
        </p>
        <div>
          <LinkButton href="/" variant="primary" size="md">
            Return to store
          </LinkButton>
        </div>
      </div>
    )
  }

  return (
    <div className={styles.page}>
      <h1 className={styles.heading}>Review your order</h1>
      <p className={styles.lead}>
        Share your honest experience with <strong>{invite?.product_title}</strong>.
      </p>

      <form className={styles.card} onSubmit={handleSubmit}>
        {submitError && (
          <p className={styles.alert} role="alert">
            {submitError}
          </p>
        )}

        <div className={styles.field}>
          <span className={styles.label} id="review-rating-label">
            Overall rating
          </span>
          <div className={styles.ratingRow} role="radiogroup" aria-labelledby="review-rating-label">
            {[1, 2, 3, 4, 5].map((value) => {
              const selected = rating === value
              return (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setRating(value)}
                  className={`${styles.ratingBtn} ${selected ? styles.ratingBtnSelected : ""}`}
                >
                  {value} {value === 1 ? "star" : "stars"}
                </button>
              )
            })}
          </div>
        </div>

        <div className={styles.field}>
          <label className={styles.label} htmlFor="review-author">
            Your display name
          </label>
          <input
            id="review-author"
            type="text"
            required
            maxLength={80}
            value={authorName}
            onChange={(e) => setAuthorName(e.target.value)}
            className={styles.input}
          />
        </div>

        <div className={styles.field}>
          <label className={styles.label} htmlFor="review-title">
            Review headline
          </label>
          <input
            id="review-title"
            type="text"
            required
            minLength={2}
            maxLength={120}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className={styles.input}
          />
        </div>

        <div className={styles.field}>
          <label className={styles.label} htmlFor="review-body">
            Your review
          </label>
          <textarea
            id="review-body"
            required
            minLength={5}
            maxLength={2000}
            rows={5}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            className={styles.textarea}
          />
        </div>

        <div>
          <Button type="submit" variant="primary" size="lg" loading={busy}>
            Submit verified review
          </Button>
        </div>
      </form>
    </div>
  )
}
