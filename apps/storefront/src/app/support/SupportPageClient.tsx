"use client"

import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  Clock,
  PackageSearch,
  RotateCcw,
  Upload,
  X,
} from "lucide-react"
import Link from "next/link"
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react"
import { Button } from "@/ui/Button"
import { StoreImage } from "@/ui/StoreImage"
import styles from "./page.module.css"

const SUPPORT_TOPICS = [
  { value: "order-status", label: "Order status or tracking" },
  { value: "damaged-item", label: "Damaged, misprinted, or wrong item" },
  { value: "personalisation", label: "Personalization question or change" },
  { value: "shipping", label: "Shipping and delivery" },
  { value: "returns", label: "Returns, reprints, or refunds" },
  { value: "report-design", label: "Report this design" },
  { value: "other", label: "Other question" },
] as const

type TopicValue = (typeof SUPPORT_TOPICS)[number]["value"]

function resolveInitialTopic(raw: string): TopicValue {
  const found = SUPPORT_TOPICS.find((t) => t.value === raw)
  return found ? found.value : "order-status"
}

export interface SupportPageClientProps {
  initialTopic?: string
  initialOrderNumber?: string
  initialEmail?: string
  productHandle?: string | null
  productTitle?: string | null
  replyTimeLine?: string | null
  replyTimePlaceholder?: boolean
}

export function SupportPageClient({
  initialTopic = "",
  initialOrderNumber = "",
  initialEmail = "",
  productHandle = null,
  productTitle = null,
  replyTimeLine = null,
  replyTimePlaceholder = false,
}: SupportPageClientProps) {
  const [topic, setTopic] = useState<TopicValue>(() => resolveInitialTopic(initialTopic))
  const [topicOpen, setTopicOpen] = useState(false)
  const [activeOptionIdx, setActiveOptionIdx] = useState(() =>
    Math.max(
      0,
      SUPPORT_TOPICS.findIndex((t) => t.value === resolveInitialTopic(initialTopic))
    )
  )
  const [orderNumber, setOrderNumber] = useState(initialOrderNumber)
  const [email, setEmail] = useState(initialEmail)
  const [message, setMessage] = useState("")
  const [submissionKey, setSubmissionKey] = useState<string>(() =>
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "")
      : `sup_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`
  )
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() =>
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? `sup-${crypto.randomUUID()}`
      : `sup-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
  )
  const [photoAttachment, setPhotoAttachment] = useState<{
    id: string
    url: string
    name: string
  } | null>(null)
  const [uploadingPhoto, setUploadingPhoto] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<number>(0)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [submittedTicket, setSubmittedTicket] = useState<{
    id: string
    ticket_number: string
    topic: string
    email_sent: boolean
  } | null>(null)

  const topicWrapRef = useRef<HTMLDivElement>(null)
  const topicTriggerRef = useRef<HTMLButtonElement>(null)
  const messageRef = useRef<HTMLTextAreaElement>(null)
  const lastFileRef = useRef<File | null>(null)
  const topicListId = useId()
  const topicLabelId = useId()
  const topicValueId = useId()

  useEffect(() => {
    if (!topicOpen) return
    function onDocClick(e: MouseEvent) {
      if (
        topicWrapRef.current &&
        e.target instanceof Node &&
        !topicWrapRef.current.contains(e.target)
      ) {
        setTopicOpen(false)
      }
    }
    document.addEventListener("mousedown", onDocClick)
    return () => document.removeEventListener("mousedown", onDocClick)
  }, [topicOpen])

  function handleTopicKeyDown(e: ReactKeyboardEvent<HTMLButtonElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault()
      if (!topicOpen) {
        setTopicOpen(true)
      } else {
        setActiveOptionIdx((i) => Math.min(SUPPORT_TOPICS.length - 1, i + 1))
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      if (!topicOpen) {
        setTopicOpen(true)
      } else {
        setActiveOptionIdx((i) => Math.max(0, i - 1))
      }
    } else if (e.key === "Home" && topicOpen) {
      e.preventDefault()
      setActiveOptionIdx(0)
    } else if (e.key === "End" && topicOpen) {
      e.preventDefault()
      setActiveOptionIdx(SUPPORT_TOPICS.length - 1)
    } else if (e.key === "Escape" && topicOpen) {
      e.preventDefault()
      setTopicOpen(false)
      topicTriggerRef.current?.focus()
    } else if ((e.key === "Enter" || e.key === " ") && topicOpen) {
      e.preventDefault()
      const chosen = SUPPORT_TOPICS[activeOptionIdx]
      if (chosen) setTopic(chosen.value)
      setTopicOpen(false)
    }
  }

  function uploadSupportFile(file: File) {
    lastFileRef.current = file
    setUploadError(null)
    setUploadingPhoto(true)
    setUploadProgress(5)

    const fd = new FormData()
    fd.append("file", file)
    fd.append("purpose", "support")
    fd.append("submission_key", submissionKey)

    const xhr = new XMLHttpRequest()
    xhr.open("POST", "/api/uploads")
    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && evt.total > 0) {
        const pct = Math.min(99, Math.max(5, Math.round((evt.loaded / evt.total) * 100)))
        setUploadProgress(pct)
      }
    }
    xhr.onload = () => {
      setUploadingPhoto(false)
      let json: { id?: string; url?: string; error?: string } = {}
      try {
        json = JSON.parse(xhr.responseText || "{}")
      } catch {
        json = {}
      }
      if (xhr.status < 200 || xhr.status >= 300 || !json.id || !json.url) {
        setUploadProgress(0)
        setUploadError(json.error || "Could not upload image. Choose a JPEG, PNG, or WebP file.")
        return
      }
      setUploadProgress(100)
      setPhotoAttachment({ id: json.id, url: json.url, name: file.name })
    }
    xhr.onerror = () => {
      setUploadingPhoto(false)
      setUploadProgress(0)
      setUploadError("Upload failed due to a connection error. Try again.")
    }
    xhr.send(fd)
  }

  function handlePhotoUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ""
    if (!file) return
    uploadSupportFile(file)
  }

  function handleDamagedShortcut() {
    const idx = SUPPORT_TOPICS.findIndex((t) => t.value === "damaged-item")
    setTopic("damaged-item")
    if (idx >= 0) setActiveOptionIdx(idx)
    messageRef.current?.focus()
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setFormError(null)
    setFieldErrors({})

    const localErrors: Record<string, string> = {}
    if (!email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim())) {
      localErrors.email = "Enter a valid email address so we can reply."
    }
    if (message.trim().length < 10) {
      localErrors.message = "Tell us a bit more (at least 10 characters)."
    }
    if (Object.keys(localErrors).length > 0) {
      setFieldErrors(localErrors)
      setFormError("Please fix the highlighted fields.")
      return
    }

    setSubmitting(true)
    try {
      const res = await fetch("/api/support/tickets", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({
          topic,
          order_number: orderNumber.trim() || null,
          product_handle: productHandle || null,
          product_title: productTitle || null,
          email: email.trim(),
          message: message.trim(),
          photo_upload_id: photoAttachment?.id ?? null,
          submission_key: submissionKey,
        }),
      })
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean
        email_sent?: boolean
        ticket?: { id: string; ticket_number: string; topic: string; email_sent?: boolean }
        error?: string
        field_errors?: Record<string, string>
      }
      if (!res.ok || !json.ok || !json.ticket) {
        if (json.field_errors) setFieldErrors(json.field_errors)
        setFormError(json.error || "Could not send your support request. Please try again.")
        return
      }
      setSubmittedTicket({
        id: json.ticket.id,
        ticket_number: json.ticket.ticket_number,
        topic: json.ticket.topic,
        email_sent: json.email_sent === true || json.ticket.email_sent === true,
      })
    } catch {
      setFormError("Could not reach the support service. Please try again.")
    } finally {
      setSubmitting(false)
    }
  }

  const currentTopicLabel =
    SUPPORT_TOPICS.find((t) => t.value === topic)?.label || "Order status or tracking"

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <h1 className={styles.title}>How can we help?</h1>
        <p className={styles.subtitle}>
          Send us a note about an order, a personalization detail, a damaged print, or a design
          concern. We reply by email with your ticket reference.
        </p>
        {replyTimeLine && (
          <p
            className={styles.replyTime}
            data-testid="support-reply-time"
            data-unconfirmed={replyTimePlaceholder ? "true" : undefined}
          >
            <Clock size={15} aria-hidden="true" />
            <span>{replyTimeLine}</span>
          </p>
        )}
      </header>

      <div className={styles.shortcutRow} data-testid="support-shortcuts">
        <Link href="/track-order" className={styles.shortcutBtn} data-testid="shortcut-track-order">
          <PackageSearch size={16} aria-hidden="true" />
          <span>Track an order</span>
        </Link>
        <button
          type="button"
          className={styles.shortcutBtn}
          onClick={handleDamagedShortcut}
          data-testid="shortcut-damaged-item"
        >
          <RotateCcw size={16} aria-hidden="true" />
          <span>Damaged or misprinted item</span>
        </button>
      </div>

      <div className={styles.grid}>
        <section className={styles.formCard} aria-label="Submit a support ticket">
          {submittedTicket ? (
            <div className={styles.confirmation} data-testid="support-confirmation">
              <CheckCircle2 size={28} className={styles.confirmIcon} aria-hidden="true" />
              <h2 className={styles.confirmTitle}>
                Request received ({submittedTicket.ticket_number})
              </h2>
              <p className={styles.confirmBody}>
                Your support request has been received. Keep reference{" "}
                <strong data-testid="support-ticket-number">{submittedTicket.ticket_number}</strong>{" "}
                handy if you follow up.
                {submittedTicket.email_sent && (
                  <>
                    {" "}
                    A confirmation email has been sent to <strong>{email}</strong>.
                  </>
                )}
              </p>
              <div className={styles.confirmActions}>
                <Button
                  variant="secondary"
                  size="md"
                  onClick={() => {
                    setSubmittedTicket(null)
                    setMessage("")
                    setPhotoAttachment(null)
                    setSubmissionKey(
                      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
                        ? crypto.randomUUID().replace(/-/g, "")
                        : `sup_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`
                    )
                    setIdempotencyKey(
                      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
                        ? `sup-${crypto.randomUUID()}`
                        : `sup-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
                    )
                  }}
                >
                  Send another request
                </Button>
                <Link href="/" className={styles.backHomeLink}>
                  Back to shop
                </Link>
              </div>
            </div>
          ) : (
            <form className={styles.form} onSubmit={(e) => void handleSubmit(e)} noValidate>
              {productHandle && (
                <div className={styles.attachedProduct} data-testid="support-attached-product">
                  <span className={styles.attachedLabel}>Product attached</span>
                  <strong className={styles.attachedValue}>
                    {productTitle || productHandle}
                  </strong>
                </div>
              )}

              {formError && (
                <p className={styles.errorAlert} role="alert" data-testid="support-form-error">
                  {formError}
                </p>
              )}

              <div className={styles.field}>
                <span id={topicLabelId} className={styles.label}>
                  Topic
                </span>
                <div className={styles.listboxWrap} ref={topicWrapRef}>
                  <button
                    ref={topicTriggerRef}
                    type="button"
                    className={styles.listboxTrigger}
                    aria-labelledby={`${topicLabelId} ${topicValueId}`}
                    aria-haspopup="listbox"
                    aria-expanded={topicOpen}
                    aria-controls={topicListId}
                    onClick={() => setTopicOpen((v) => !v)}
                    onKeyDown={handleTopicKeyDown}
                    data-testid="support-topic-trigger"
                  >
                    <span id={topicValueId}>{currentTopicLabel}</span>
                    <ChevronDown size={16} aria-hidden="true" />
                  </button>
                  {topicOpen && (
                    <ul
                      id={topicListId}
                      role="listbox"
                      aria-labelledby={topicLabelId}
                      className={styles.listboxMenu}
                      data-testid="support-topic-listbox"
                    >
                      {SUPPORT_TOPICS.map((item, idx) => (
                        <li
                          key={item.value}
                          role="option"
                          aria-selected={topic === item.value}
                        >
                          <button
                            type="button"
                            className={[
                              styles.listboxOption,
                              topic === item.value ? styles.listboxOptionSelected : "",
                              activeOptionIdx === idx ? styles.listboxOptionActive : "",
                            ]
                              .filter(Boolean)
                              .join(" ")}
                            onClick={() => {
                              setTopic(item.value)
                              setActiveOptionIdx(idx)
                              setTopicOpen(false)
                              topicTriggerRef.current?.focus()
                            }}
                            data-testid={`support-topic-${item.value}`}
                          >
                            {item.label}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              <div className={styles.fieldRow}>
                <div className={styles.field}>
                  <label htmlFor="support-email" className={styles.label}>
                    Email address
                  </label>
                  <input
                    id="support-email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    required
                    aria-invalid={Boolean(fieldErrors.email)}
                    className={[styles.input, fieldErrors.email ? styles.inputError : ""]
                      .filter(Boolean)
                      .join(" ")}
                    data-testid="support-email"
                  />
                  {fieldErrors.email && (
                    <span className={styles.fieldError}>{fieldErrors.email}</span>
                  )}
                </div>

                <div className={styles.field}>
                  <label htmlFor="support-order" className={styles.label}>
                    Order number (optional)
                  </label>
                  <input
                    id="support-order"
                    type="text"
                    value={orderNumber}
                    onChange={(e) => setOrderNumber(e.target.value)}
                    placeholder="For example #1001"
                    className={styles.input}
                    data-testid="support-order-number"
                  />
                </div>
              </div>

              <div className={styles.field}>
                <label htmlFor="support-message" className={styles.label}>
                  How can we help?
                </label>
                <textarea
                  ref={messageRef}
                  id="support-message"
                  rows={5}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  maxLength={3000}
                  required
                  aria-invalid={Boolean(fieldErrors.message)}
                  className={[styles.textarea, fieldErrors.message ? styles.inputError : ""]
                    .filter(Boolean)
                    .join(" ")}
                  data-testid="support-message"
                />
                {fieldErrors.message && (
                  <span className={styles.fieldError}>{fieldErrors.message}</span>
                )}
              </div>

              <div className={styles.field}>
                <label htmlFor="support-photo" className={styles.label}>
                  Attach a photo (optional)
                </label>
                <div className={styles.uploadRow}>
                  <label htmlFor="support-photo" className={styles.uploadBtn}>
                    <Upload size={15} aria-hidden="true" />
                    <span>
                      {uploadingPhoto
                        ? `Uploading (${uploadProgress}%)...`
                        : photoAttachment
                          ? "Replace photo"
                          : "Choose image"}
                    </span>
                  </label>
                  <input
                    id="support-photo"
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    disabled={uploadingPhoto}
                    onChange={handlePhotoUpload}
                    className={styles.hiddenFile}
                  />
                </div>

                {uploadingPhoto && (
                  <div
                    className={styles.uploadProgressWrap}
                    role="status"
                    aria-live="polite"
                    data-testid="support-upload-progress"
                  >
                    <div
                      className={styles.uploadProgressTrack}
                      role="progressbar"
                      aria-label="Photo upload progress"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={uploadProgress}
                    >
                      <div
                        className={styles.uploadProgressFill}
                        style={{ width: `${uploadProgress}%` }}
                      />
                    </div>
                    <span className={styles.uploadProgressLabel}>
                      Uploading photo... {uploadProgress}%
                    </span>
                  </div>
                )}

                {uploadError && (
                  <div
                    className={styles.uploadErrorRow}
                    role="alert"
                    data-testid="support-upload-error"
                  >
                    <AlertCircle size={15} aria-hidden="true" />
                    <span className={styles.uploadErrorText}>{uploadError}</span>
                    {lastFileRef.current && (
                      <button
                        type="button"
                        className={styles.retryBtn}
                        onClick={() => {
                          if (lastFileRef.current) uploadSupportFile(lastFileRef.current)
                        }}
                        data-testid="support-upload-retry"
                      >
                        Retry
                      </button>
                    )}
                  </div>
                )}

                {photoAttachment && !uploadingPhoto && (
                  <div
                    className={styles.attachedPhotoCard}
                    role="status"
                    data-testid="support-photo-attached"
                  >
                    <StoreImage
                      src={photoAttachment.url}
                      alt="Uploaded support attachment"
                      width={52}
                      height={52}
                      className={styles.previewImg}
                    />
                    <div className={styles.attachedPhotoMeta}>
                      <span className={styles.attachedStatus}>
                        <CheckCircle2 size={14} aria-hidden="true" />
                        <span>Photo attached</span>
                      </span>
                      <span className={styles.attachedFileName}>{photoAttachment.name}</span>
                    </div>
                    <button
                      type="button"
                      className={styles.removePhotoBtn}
                      onClick={() => {
                        setPhotoAttachment(null)
                        setUploadProgress(0)
                        setUploadError(null)
                      }}
                      data-testid="support-photo-remove"
                    >
                      <X size={14} aria-hidden="true" />
                      <span>Remove</span>
                    </button>
                  </div>
                )}
              </div>

              <div className={styles.submitRow}>
                <Button
                  type="submit"
                  variant="primary"
                  size="lg"
                  loading={submitting}
                  data-testid="support-submit"
                >
                  Submit ticket
                </Button>
              </div>
            </form>
          )}
        </section>

        <aside className={styles.aside} aria-label="Quick help links">
          <div className={styles.asideCard}>
            <PackageSearch size={20} className={styles.asideIcon} aria-hidden="true" />
            <h2 className={styles.asideTitle}>Looking for a package?</h2>
            <p className={styles.asideText}>
              Check production progress and live carrier tracking with your order number and email.
            </p>
            <Link href="/track-order" className={styles.asideLink}>
              Track an order
            </Link>
          </div>

          <div className={styles.asideCard}>
            <RotateCcw size={20} className={styles.asideIcon} aria-hidden="true" />
            <h2 className={styles.asideTitle}>Damaged or misprinted item?</h2>
            <p className={styles.asideText}>
              Attach a photo above within 30 days of delivery and we will arrange a free reprint or
              refund.
            </p>
            <Link href="/returns" className={styles.asideLink}>
              Read returns policy
            </Link>
          </div>
        </aside>
      </div>
    </div>
  )
}
