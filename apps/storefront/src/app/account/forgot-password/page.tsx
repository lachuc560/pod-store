import type { Metadata } from "next"
import { ForgotPasswordForm } from "../AuthFormsClient"
import styles from "../account.module.css"

export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "Forgot password",
  robots: { index: false, follow: false },
}

export default function ForgotPasswordPage() {
  return (
    <div className={styles.authPage}>
      <div className={styles.headerRow}>
        <div>
          <h1 className={styles.heading}>Forgot password</h1>
          <p className={styles.subheading}>
            Enter your account email and we will send a link to choose a new password.
          </p>
        </div>
      </div>
      <ForgotPasswordForm />
    </div>
  )
}
