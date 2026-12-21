import type { Metadata } from "next"
import { ResetPasswordForm } from "../AuthFormsClient"
import styles from "../account.module.css"

export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "Reset password",
  robots: { index: false, follow: false },
}

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; email?: string }>
}) {
  const sp = await searchParams
  const token = typeof sp.token === "string" ? sp.token.trim() : ""
  const email = typeof sp.email === "string" ? sp.email.trim() : ""

  return (
    <div className={styles.authPage}>
      <div className={styles.headerRow}>
        <div>
          <h1 className={styles.heading}>Choose a new password</h1>
          <p className={styles.subheading}>
            Set a new password of at least 8 characters for your account.
          </p>
        </div>
      </div>
      <ResetPasswordForm initialToken={token} initialEmail={email} />
    </div>
  )
}
