"use client"

import { CheckCircle2 } from "lucide-react"
import Link from "next/link"
import { useState } from "react"
import { RegisterForm } from "@/app/account/AuthFormsClient"
import styles from "@/app/account/account.module.css"

export function GuestOrderCreateAccount({ email }: { email: string }) {
  const [created, setCreated] = useState(false)

  if (!email) return null

  if (created) {
    return (
      <section className={styles.card} data-testid="guest-account-created">
        <div className={styles.alertSuccess} role="status">
          <CheckCircle2 size={18} className={styles.alertIcon} aria-hidden="true" />
          <span>
            Your account for <strong>{email}</strong> is ready. View this order and future tracking
            updates on your{" "}
            <Link href="/account" className={styles.inlineLink}>
              account page
            </Link>
            .
          </span>
        </div>
      </section>
    )
  }

  return (
    <section
      aria-labelledby="guest-create-account-heading"
      data-testid="guest-create-account-card"
    >
      <p id="guest-create-account-heading" className="sr-only">
        Create an account for {email}
      </p>
      <RegisterForm
        initialEmail={email}
        lockEmail
        heading={`Create an account for ${email}`}
        onSuccess={() => setCreated(true)}
      />
    </section>
  )
}
