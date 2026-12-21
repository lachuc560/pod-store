import type { Metadata } from "next"
import { redirect } from "next/navigation"
import { getCurrentCustomerServer } from "@/lib/account-server"
import { RegisterForm } from "../AuthFormsClient"
import styles from "../account.module.css"

export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "Create account",
  robots: { index: false, follow: false },
}

export default async function AccountRegisterPage({
  searchParams,
}: {
  searchParams: Promise<{ email?: string }>
}) {
  const customer = await getCurrentCustomerServer()
  if (customer) {
    redirect("/account")
  }
  const sp = await searchParams
  const initialEmail = typeof sp.email === "string" ? sp.email.trim() : ""

  return (
    <div className={styles.authPage}>
      <div className={styles.headerRow}>
        <div>
          <h1 className={styles.heading}>Create an account</h1>
          <p className={styles.subheading}>
            Save your shipping addresses, track orders in one place, and keep your wishlist synced.
          </p>
        </div>
      </div>
      <RegisterForm initialEmail={initialEmail} />
    </div>
  )
}
