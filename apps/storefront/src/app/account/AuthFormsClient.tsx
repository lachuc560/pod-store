"use client"

import { AlertCircle, CheckCircle2 } from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useState, type FormEvent } from "react"
import type { CustomerProfile } from "@/lib/account-server"
import { readLocalWishlistIds, writeLocalWishlistIds } from "@/lib/wishlist"
import { Button } from "@/ui/Button"
import styles from "./account.module.css"
import {
  type AuthErrors,
  type AuthField,
  emptyAuthErrors,
  hasAuthErrors,
  mapAuthApiError,
  validateLoginInput,
  validateRegisterInput,
} from "./auth-errors"

const FIELD_ORDER: readonly AuthField[] = ["first_name", "last_name", "email", "password"]

/** Move focus to the first field that has an error, so the message is read where it applies. */
function focusFirstInvalid(prefix: string, errors: AuthErrors) {
  const first = FIELD_ORDER.find((f) => errors.fields[f])
  if (!first) return
  const id = `${prefix}-${first.replace("_", "-")}`
  window.setTimeout(() => document.getElementById(id)?.focus(), 0)
}

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null
  return (
    <p id={id} className={styles.fieldError} data-testid={id}>
      {message}
    </p>
  )
}

function fieldA11y(id: string, message?: string) {
  return message ? { "aria-invalid": true as const, "aria-describedby": id } : {}
}

function syncSignedInState(customer: CustomerProfile | null) {
  if (typeof document !== "undefined") {
    document.documentElement.dataset.signedIn = customer ? "1" : "0"
  }
  if (customer) {
    writeLocalWishlistIds(customer.wishlist_ids)
  }
}

export function LoginForm({
  onSuccess,
  initialEmail = "",
}: {
  onSuccess?: (customer: CustomerProfile) => void
  initialEmail?: string
}) {
  const router = useRouter()
  const [email, setEmail] = useState(initialEmail)
  const [password, setPassword] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [errors, setErrors] = useState<AuthErrors>(emptyAuthErrors)

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    const clientErrors = validateLoginInput({ email, password })
    setErrors(clientErrors)
    if (hasAuthErrors(clientErrors)) {
      focusFirstInvalid("login", clientErrors)
      return
    }
    setSubmitting(true)
    try {
      const guestWishlistIds = readLocalWishlistIds()
      const res = await fetch("/api/account/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          password,
          guest_wishlist_ids: guestWishlistIds,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as {
        customer?: CustomerProfile
        error?: string
      }
      if (!res.ok || !data.customer) {
        const mapped = mapAuthApiError(data.error, res.status, "login")
        setErrors(mapped)
        focusFirstInvalid("login", mapped)
        return
      }
      syncSignedInState(data.customer)
      if (onSuccess) {
        onSuccess(data.customer)
      } else {
        router.push("/account")
        router.refresh()
      }
    } catch {
      setErrors({
        form: "Could not connect to sign in. Check your connection and try again.",
        fields: {},
      })
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className={styles.card}>
      <h2 className={styles.sectionTitle}>Sign in</h2>
      <form onSubmit={handleSubmit} className={styles.form} data-testid="login-form" noValidate>
        {errors.form && (
          <div className={styles.alertError} role="alert" data-testid="auth-error">
            <AlertCircle size={18} className={styles.alertIcon} aria-hidden="true" />
            <span>{errors.form}</span>
          </div>
        )}
        <div className={styles.field}>
          <label htmlFor="login-email" className={styles.label}>
            Email address
          </label>
          <input
            id="login-email"
            name="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={`${styles.input} ${errors.fields.email ? styles.inputError : ""}`}
            {...fieldA11y("login-email-error", errors.fields.email)}
          />
          <FieldError id="login-email-error" message={errors.fields.email} />
        </div>
        <div className={styles.field}>
          <label htmlFor="login-password" className={styles.label}>
            Password
          </label>
          <input
            id="login-password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={`${styles.input} ${errors.fields.password ? styles.inputError : ""}`}
            {...fieldA11y("login-password-error", errors.fields.password)}
          />
          <FieldError id="login-password-error" message={errors.fields.password} />
        </div>
        <Button type="submit" variant="primary" size="lg" loading={submitting} fullWidth>
          Sign in
        </Button>
      </form>
      <div className={styles.authLinks}>
        <span>
          Forgot your password?{" "}
          <Link href="/account/forgot-password" className={styles.inlineLink}>
            Reset password
          </Link>
        </span>
        <span>
          New here?{" "}
          <Link href="/account/register" className={styles.inlineLink}>
            Create an account
          </Link>
        </span>
      </div>
    </div>
  )
}

export function RegisterForm({
  initialEmail = "",
  lockEmail = false,
  heading = "Create your account",
  onSuccess,
}: {
  initialEmail?: string
  lockEmail?: boolean
  heading?: string
  onSuccess?: (customer: CustomerProfile) => void
}) {
  const router = useRouter()
  const [firstName, setFirstName] = useState("")
  const [lastName, setLastName] = useState("")
  const [email, setEmail] = useState(initialEmail)
  const [password, setPassword] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [errors, setErrors] = useState<AuthErrors>(emptyAuthErrors)

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    const clientErrors = validateRegisterInput({ email, password, firstName, lastName })
    setErrors(clientErrors)
    if (hasAuthErrors(clientErrors)) {
      focusFirstInvalid("register", clientErrors)
      return
    }
    setSubmitting(true)
    try {
      const guestWishlistIds = readLocalWishlistIds()
      const res = await fetch("/api/account/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          password,
          first_name: firstName,
          last_name: lastName,
          guest_wishlist_ids: guestWishlistIds,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as {
        customer?: CustomerProfile
        error?: string
      }
      if (!res.ok || !data.customer) {
        const mapped = mapAuthApiError(data.error, res.status, "register")
        setErrors(mapped)
        focusFirstInvalid("register", mapped)
        return
      }
      syncSignedInState(data.customer)
      if (onSuccess) {
        onSuccess(data.customer)
      } else {
        router.push("/account")
        router.refresh()
      }
    } catch {
      setErrors({
        form: "Could not connect to create your account. Check your connection and try again.",
        fields: {},
      })
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className={styles.card}>
      <h2 className={styles.sectionTitle}>{heading}</h2>
      <form onSubmit={handleSubmit} className={styles.form} data-testid="register-form" noValidate>
        {errors.form && (
          <div className={styles.alertError} role="alert" data-testid="auth-error">
            <AlertCircle size={18} className={styles.alertIcon} aria-hidden="true" />
            <span>{errors.form}</span>
          </div>
        )}
        <div className={styles.fieldRow}>
          <div className={styles.field}>
            <label htmlFor="register-first-name" className={styles.label}>
              First name
            </label>
            <input
              id="register-first-name"
              name="first_name"
              type="text"
              autoComplete="given-name"
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              className={`${styles.input} ${errors.fields.first_name ? styles.inputError : ""}`}
              {...fieldA11y("register-first-name-error", errors.fields.first_name)}
            />
            <FieldError id="register-first-name-error" message={errors.fields.first_name} />
          </div>
          <div className={styles.field}>
            <label htmlFor="register-last-name" className={styles.label}>
              Last name
            </label>
            <input
              id="register-last-name"
              name="last_name"
              type="text"
              autoComplete="family-name"
              value={lastName}
              onChange={(e) => setLastName(e.target.value)}
              className={`${styles.input} ${errors.fields.last_name ? styles.inputError : ""}`}
              {...fieldA11y("register-last-name-error", errors.fields.last_name)}
            />
            <FieldError id="register-last-name-error" message={errors.fields.last_name} />
          </div>
        </div>
        <div className={styles.field}>
          <label htmlFor="register-email" className={styles.label}>
            Email address
          </label>
          <input
            id="register-email"
            name="email"
            type="email"
            autoComplete="email"
            required
            readOnly={lockEmail}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={`${styles.input} ${errors.fields.email ? styles.inputError : ""}`}
            {...fieldA11y("register-email-error", errors.fields.email)}
          />
          <FieldError id="register-email-error" message={errors.fields.email} />
        </div>
        <div className={styles.field}>
          <label htmlFor="register-password" className={styles.label}>
            Password
          </label>
          <input
            id="register-password"
            name="password"
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={`${styles.input} ${errors.fields.password ? styles.inputError : ""}`}
            aria-invalid={errors.fields.password ? true : undefined}
            aria-describedby={
              errors.fields.password
                ? "register-password-error register-password-help"
                : "register-password-help"
            }
          />
          <FieldError id="register-password-error" message={errors.fields.password} />
          <p id="register-password-help" className={styles.helpText}>
            At least 8 characters.
          </p>
        </div>
        <Button type="submit" variant="primary" size="lg" loading={submitting} fullWidth>
          Create account
        </Button>
      </form>
      {!lockEmail && (
        <div className={styles.authLinks}>
          <span>
            Already have an account?{" "}
            <Link href="/account/login" className={styles.inlineLink}>
              Sign in
            </Link>
          </span>
        </div>
      )}
    </div>
  )
}

export function ForgotPasswordForm() {
  const [email, setEmail] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sentMessage, setSentMessage] = useState<string | null>(null)

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setSentMessage(null)
    setSubmitting(true)
    try {
      const res = await fetch("/api/account/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      })
      const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string }
      if (!res.ok) {
        setError(data.error || "Could not send a reset link right now.")
        return
      }
      setSentMessage(
        data.message ||
          "If an account exists for that email address, we have sent instructions to reset your password."
      )
    } catch {
      setError("Could not connect right now. Check your connection and try again.")
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className={styles.card}>
      <h2 className={styles.sectionTitle}>Reset your password</h2>
      <form
        onSubmit={handleSubmit}
        className={styles.form}
        data-testid="forgot-password-form"
        noValidate
      >
        {error && (
          <div className={styles.alertError} role="alert">
            <AlertCircle size={18} className={styles.alertIcon} aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}
        {sentMessage && (
          <div className={styles.alertSuccess} role="status" data-testid="forgot-password-sent">
            <CheckCircle2 size={18} className={styles.alertIcon} aria-hidden="true" />
            <span>{sentMessage}</span>
          </div>
        )}
        <div className={styles.field}>
          <label htmlFor="forgot-email" className={styles.label}>
            Email address
          </label>
          <input
            id="forgot-email"
            name="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={styles.input}
          />
        </div>
        <Button type="submit" variant="primary" size="lg" loading={submitting} fullWidth>
          Send reset link
        </Button>
      </form>
      <div className={styles.authLinks}>
        <Link href="/account/login" className={styles.inlineLink}>
          Back to sign in
        </Link>
      </div>
    </div>
  )
}

export function ResetPasswordForm({
  initialToken,
  initialEmail,
}: {
  initialToken: string
  initialEmail: string
}) {
  const [password, setPassword] = useState("")
  const [confirm, setConfirm] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (password.length < 8) {
      setError("Use at least 8 characters for your new password.")
      return
    }
    if (password !== confirm) {
      setError("Passwords do not match. Re-enter both fields.")
      return
    }
    setSubmitting(true)
    try {
      const res = await fetch("/api/account/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: initialToken,
          email: initialEmail,
          password,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) {
        setError(data.error || "Could not update your password. Request a new reset link.")
        return
      }
      setDone(true)
    } catch {
      setError("Could not connect right now. Check your connection and try again.")
    } finally {
      setSubmitting(false)
    }
  }

  if (done) {
    return (
      <div className={styles.card}>
        <div className={styles.alertSuccess} role="status" data-testid="reset-password-done">
          <CheckCircle2 size={18} className={styles.alertIcon} aria-hidden="true" />
          <span>Your password has been updated. You can sign in now with your new password.</span>
        </div>
        <div className={styles.authLinks}>
          <Link href="/account/login" className={styles.inlineLink}>
            Sign in to your account
          </Link>
        </div>
      </div>
    )
  }

  return (
    <div className={styles.card}>
      <h2 className={styles.sectionTitle}>Choose a new password</h2>
      <form
        onSubmit={handleSubmit}
        className={styles.form}
        data-testid="reset-password-form"
        noValidate
      >
        {error && (
          <div className={styles.alertError} role="alert">
            <AlertCircle size={18} className={styles.alertIcon} aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}
        <div className={styles.field}>
          <label htmlFor="reset-password" className={styles.label}>
            New password
          </label>
          <input
            id="reset-password"
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={styles.input}
          />
        </div>
        <div className={styles.field}>
          <label htmlFor="reset-confirm" className={styles.label}>
            Confirm new password
          </label>
          <input
            id="reset-confirm"
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            className={styles.input}
          />
        </div>
        <Button type="submit" variant="primary" size="lg" loading={submitting} fullWidth>
          Save new password
        </Button>
      </form>
    </div>
  )
}
