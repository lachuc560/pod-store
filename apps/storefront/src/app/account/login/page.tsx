import type { Metadata } from "next"
import { redirect } from "next/navigation"
import { getCurrentCustomerServer } from "@/lib/account-server"
import { LoginForm } from "../AuthFormsClient"
import styles from "../account.module.css"

export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "Sign in",
  robots: { index: false, follow: false },
}

export default async function AccountLoginPage() {
  const customer = await getCurrentCustomerServer()
  if (customer) {
    redirect("/account")
  }
  return (
    <div className={styles.authPage}>
      <div className={styles.headerRow}>
        <div>
          <h1 className={styles.heading}>Sign in</h1>
          <p className={styles.subheading}>
            Access your saved addresses, order history, and wishlist.
          </p>
        </div>
      </div>
      <LoginForm />
    </div>
  )
}
