"use client"

import { CheckCircle2, Star, Upload, X } from "lucide-react"
import { useEffect, useId, useState, type ChangeEvent, type FormEvent } from "react"
import { Button } from "@/ui/Button"
import { IconButton } from "@/ui/IconButton"
import { StoreImage } from "@/ui/StoreImage"
import styles from "./WriteReviewDialog.module.css"

export interface WriteReviewDialogProps {
  open: boolean
  onClose: () => void
  productHandle?: string | null
  productTitle?: string | null
}

type DialogStep = "verify" | "emailed" | "compose" | "submitted"

interface UploadedReviewPhoto {
  id: string
  url: string
}

export function WriteReviewDialog({
  open,
  onClose,
  productHandle = null,
  productTitle = null,
}: WriteReviewDialogProps) {
  const titleId = useId()
  const [step, setStep] = useState<DialogStep>("verify")
  const [orderNumber, setOrderNumber] = useState("")
  const [email, setEmail] = useState("")
  const [checking, setChecking] = useState(false)
  const [verifyError, setVerifyError] = useState<string | null>(null)
  const [emailedMessage, setEmailedMessage] = useState<string>("")
  const [emailedTitle, setEmailedTitle] = useState<string>("Check your inbox")

  const [reviewToken, setReviewToken] = useState<string | null>(null)
  const [matchedTitle, setMatchedTitle] = useState<string>(productTitle || "")
  const [rating, setRating] = useState<number>(5)
  const [authorName, setAuthorName] = useState("")
  const [title, setTitle] = useState("")
  const [body, setBody] = useState("")
  const [photos, setPhotos] = useState<UploadedReviewPhoto[]>([])
  const [uploadingPhoto, setUploadingPhoto] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    if (!open) return
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [open, onClose])

  if (!open) return null

  async function handleVerifyOrder(e: FormEvent) {
    e.preventDefault()
    setVerifyError(null)
    if (!orderNumber.trim() || !email.trim()) {
      setVerifyError("Enter both your order number and the email used on your order.")
      return
    }
    setChecking(true)
    try {
      const res = await fetch("/api/reviews/check-eligibility", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          order_number: orderNumber.trim(),
          email: email.trim(),
          ...(productHandle ? { product_handle: productHandle } : {}),
        }),
      })
      const json = (await res.json().catch(() => ({}))) as {
        eligible?: boolean
        emailed?: boolean
        token?: string
        product_title?: string
        message?: string
        error?: string
        reason?: string
      }
      if (!res.ok) {
        setVerifyError(
          json.message ||
            json.error ||
            "Could not verify your order right now. Please try again."
        )
        return
      }
      if (json.reason === "not_delivered") {
        setEmailedTitle("Not delivered yet")
        setEmailedMessage(
          json.message || "Reviews open once your order is delivered. We will email you a link then."
        )
        setStep("emailed")
        return
      }
      if (json.emailed) {
        setEmailedTitle("Check your inbox")
        setEmailedMessage(
          json.message || "If that order exists we have emailed a review link."
        )
        setStep("emailed")
        return
      }
      if (!json.eligible || !json.token) {
        setVerifyError(
          json.message ||
            json.error ||
            "Reviews are from verified buyers only. Check your order number and email."
        )
        return
      }
      setReviewToken(json.token)
      if (json.product_title) setMatchedTitle(json.product_title)
      setStep("compose")
    } catch {
      setVerifyError("Could not verify your order right now. Please try again.")
    } finally {
      setChecking(false)
    }
  }

  async function handlePhotoUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file || photos.length >= 4 || !reviewToken) return
    setSubmitError(null)
    setUploadingPhoto(true)
    try {
      const fd = new FormData()
      fd.append("file", file)
      fd.append("purpose", "review")
      fd.append("review_token", reviewToken)
      const res = await fetch("/api/uploads", { method: "POST", body: fd })
      const json = (await res.json().catch(() => ({}))) as {
        id?: string
        url?: string
        error?: string
      }
      if (!res.ok || !json.id || !json.url) {
        setSubmitError(json.error || "Could not upload photo. Use a JPEG or PNG image.")
        return
      }
      setPhotos((prev) => [...prev, { id: json.id!, url: json.url! }])
    } catch {
      setSubmitError("Could not upload photo right now.")
    } finally {
      setUploadingPhoto(false)
      e.target.value = ""
    }
  }

  async function handleSubmitReview(e: FormEvent) {
    e.preventDefault()
    setSubmitError(null)
    if (!reviewToken) {
      setSubmitError("Your verification session expired. Please verify your order again.")
      setStep("verify")
      return
    }
    setSubmitting(true)
    try {
      const res = await fetch("/api/reviews/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: reviewToken,
          rating,
          author_name: authorName.trim(),
          title: title.trim(),
          body: body.trim(),
          photo_ids: photos.map((p) => p.id),
        }),
      })
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string }
      if (!res.ok || !json.ok) {
        setSubmitError(json.error || "Could not submit your review. Please check all fields.")
        return
      }
      setStep("submitted")
    } catch {
      setSubmitError("Could not reach the reviews service. Please try again.")
    } finally {
      setSubmitting(false)
    }
  }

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
        data-testid="write-review-dialog"
      >
        <div className={styles.head}>
          <h2 id={titleId} className={styles.title}>
            {step === "submitted" ? "Review received" : "Write a review"}
          </h2>
          <IconButton label="Close review dialog" variant="ghost" onClick={onClose}>
            <X size={20} aria-hidden="true" />
          </IconButton>
        </div>

        <div className={styles.body}>
          {step === "verify" && (
            <form className={styles.form} onSubmit={(e) => void handleVerifyOrder(e)} noValidate>
              <p className={styles.intro}>
                Reviews are from verified buyers after delivery. Enter your order number and email
                address to continue.
              </p>

              {verifyError && (
                <p className={styles.errorBox} role="alert" data-testid="review-verify-error">
                  {verifyError}
                </p>
              )}

              <div className={styles.field}>
                <label htmlFor="wr-order-number" className={styles.label}>
                  Order number
                </label>
                <input
                  id="wr-order-number"
                  type="text"
                  value={orderNumber}
                  onChange={(e) => setOrderNumber(e.target.value)}
                  placeholder="For example #1001"
                  className={styles.input}
                  required
                  data-testid="review-order-number"
                />
              </div>

              <div className={styles.field}>
                <label htmlFor="wr-email" className={styles.label}>
                  Email address used on the order
                </label>
                <input
                  id="wr-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className={styles.input}
                  required
                  data-testid="review-email"
                />
              </div>

              <div className={styles.actions}>
                <Button variant="secondary" size="md" onClick={onClose}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="md"
                  loading={checking}
                  data-testid="review-verify-submit"
                >
                  Verify order
                </Button>
              </div>
            </form>
          )}

          {step === "emailed" && (
            <div className={styles.successBox} data-testid="review-emailed-confirmation">
              <CheckCircle2 size={28} className={styles.successIcon} aria-hidden="true" />
              <h3 className={styles.successTitle}>{emailedTitle}</h3>
              <p className={styles.successText}>{emailedMessage}</p>
              <Button variant="primary" size="md" onClick={onClose}>
                Done
              </Button>
            </div>
          )}

          {step === "compose" && (
            <form className={styles.form} onSubmit={(e) => void handleSubmitReview(e)} noValidate>
              {matchedTitle && (
                <p className={styles.itemBadge}>
                  Reviewing <strong>{matchedTitle}</strong>
                </p>
              )}

              {submitError && (
                <p className={styles.errorBox} role="alert" data-testid="review-submit-error">
                  {submitError}
                </p>
              )}

              <fieldset className={styles.ratingFieldset}>
                <legend className={styles.label}>Rating</legend>
                <div className={styles.starRow} role="radiogroup" aria-label="Star rating">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      key={n}
                      type="button"
                      role="radio"
                      aria-checked={rating === n}
                      aria-label={`${n} ${n === 1 ? "star" : "stars"}`}
                      className={[styles.starBtn, rating >= n ? styles.starBtnActive : ""]
                        .filter(Boolean)
                        .join(" ")}
                      onClick={() => setRating(n)}
                      data-testid={`review-star-${n}`}
                    >
                      <Star
                        size={20}
                        fill={rating >= n ? "currentColor" : "none"}
                        aria-hidden="true"
                      />
                    </button>
                  ))}
                  <span className={styles.ratingValue}>{rating} out of 5</span>
                </div>
              </fieldset>

              <div className={styles.field}>
                <label htmlFor="wr-name" className={styles.label}>
                  Your name (shown publicly)
                </label>
                <input
                  id="wr-name"
                  type="text"
                  value={authorName}
                  onChange={(e) => setAuthorName(e.target.value)}
                  maxLength={80}
                  className={styles.input}
                  required
                  data-testid="review-author-name"
                />
              </div>

              <div className={styles.field}>
                <label htmlFor="wr-title" className={styles.label}>
                  Review headline
                </label>
                <input
                  id="wr-title"
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  maxLength={120}
                  className={styles.input}
                  required
                  data-testid="review-title-input"
                />
              </div>

              <div className={styles.field}>
                <label htmlFor="wr-body" className={styles.label}>
                  Your review
                </label>
                <textarea
                  id="wr-body"
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  rows={4}
                  maxLength={2000}
                  className={styles.textarea}
                  required
                  data-testid="review-body-input"
                />
              </div>

              <div className={styles.field}>
                <label htmlFor="wr-photo" className={styles.label}>
                  Add photos (optional, up to 4)
                </label>
                <div className={styles.photoUploadRow}>
                  <label htmlFor="wr-photo" className={styles.uploadTrigger}>
                    <Upload size={15} aria-hidden="true" />
                    <span>{uploadingPhoto ? "Uploading..." : "Choose photo"}</span>
                  </label>
                  <input
                    id="wr-photo"
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    disabled={uploadingPhoto || photos.length >= 4}
                    onChange={(e) => void handlePhotoUpload(e)}
                    className={styles.hiddenFile}
                  />
                  {photos.length > 0 && (
                    <div className={styles.photoPreviewRow}>
                      {photos.map((photo, idx) => (
                        <div key={photo.id} className={styles.photoPreviewItem}>
                          <StoreImage
                            src={photo.url}
                            alt={`Uploaded review photo ${idx + 1}`}
                            width={56}
                            height={56}
                            className={styles.photoThumb}
                          />
                          <button
                            type="button"
                            className={styles.removePhotoBtn}
                            aria-label={`Remove photo ${idx + 1}`}
                            onClick={() =>
                              setPhotos((prev) => prev.filter((p) => p.id !== photo.id))
                            }
                          >
                            <X size={12} aria-hidden="true" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className={styles.actions}>
                <Button variant="secondary" size="md" onClick={onClose}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="md"
                  loading={submitting}
                  data-testid="review-form-submit"
                >
                  Submit review
                </Button>
              </div>
            </form>
          )}

          {step === "submitted" && (
            <div className={styles.successBox} data-testid="review-submitted-confirmation">
              <CheckCircle2 size={28} className={styles.successIcon} aria-hidden="true" />
              <h3 className={styles.successTitle}>Thank you for your review</h3>
              <p className={styles.successText}>
                Your verified buyer review has been sent for moderation and will appear on the
                product page once approved.
              </p>
              <Button variant="primary" size="md" onClick={onClose}>
                Done
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
