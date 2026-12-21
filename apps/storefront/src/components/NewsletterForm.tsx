"use client"

import { useId, useState } from "react"
import { Button } from "@/ui/Button"
import styles from "./NewsletterForm.module.css"

export function NewsletterForm() {
  const inputId = useId()
  const statusId = useId()
  const [email, setEmail] = useState("")
  const [status, setStatus] = useState<"idle" | "loading" | "success" | "error">("idle")
  const [message, setMessage] = useState("")

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setStatus("loading")
    setMessage("")
    const { submitNewsletterEmail } = await import("./newsletter-submit")
    const result = await submitNewsletterEmail(email)
    if (!result.ok) {
      setStatus("error")
      setMessage(result.message)
      return
    }
    setStatus("success")
    setMessage(result.message)
    setEmail("")
  }

  return (
    <form className={styles.form} onSubmit={handleSubmit} noValidate data-testid="newsletter-form">
      <div className={styles.row}>
        <div className={styles.inputWrap}>
          <label htmlFor={inputId} className="sr-only">
            Email address for gift ideas and seasonal updates
          </label>
          <input
            id={inputId}
            type="email"
            name="email"
            autoComplete="email"
            placeholder="you@example.com"
            value={email}
            disabled={status === "loading"}
            aria-invalid={status === "error" ? true : undefined}
            aria-describedby={message ? statusId : undefined}
            className={[styles.input, status === "error" ? styles.inputError : ""]
              .filter(Boolean)
              .join(" ")}
            onChange={(e) => {
              setEmail(e.target.value)
              if (status === "error") {
                setStatus("idle")
                setMessage("")
              }
            }}
          />
        </div>
        <Button type="submit" variant="primary" size="md" loading={status === "loading"}>
          Subscribe
        </Button>
      </div>

      {status === "success" && message && (
        <div
          id={statusId}
          role="status"
          className={[styles.feedback, styles.feedbackSuccess].join(" ")}
        >
          <svg
            width={16}
            height={16}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            className={styles.feedbackIcon}
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="10" />
            <path d="m9 12 2 2 4-4" />
          </svg>
          <p className={styles.feedbackText}>{message}</p>
        </div>
      )}

      {status === "error" && message && (
        <div
          id={statusId}
          role="alert"
          className={[styles.feedback, styles.feedbackError].join(" ")}
        >
          <svg
            width={16}
            height={16}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            className={styles.feedbackIcon}
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="10" />
            <line x1="12" x2="12" y1="8" y2="12" />
            <line x1="12" x2="12.01" y1="16" y2="16" />
          </svg>
          <p className={styles.feedbackText}>{message}</p>
        </div>
      )}
    </form>
  )
}
