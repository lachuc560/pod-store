import type { Metadata } from "next"
import {
  fetchCustomerMe,
  fetchCustomerOrders,
  getCustomerTokenFromCookies,
} from "@/lib/account-server"
import { getStoreTimezone } from "@/lib/site-data"
import { AccountClient } from "./AccountClient"

export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "Account",
  description: "View your order history, manage saved addresses, and update your profile.",
  robots: { index: false, follow: false },
}

export default async function AccountPage() {
  const token = await getCustomerTokenFromCookies()
  const customer = token ? await fetchCustomerMe(token) : null
  const orders = token && customer ? await fetchCustomerOrders(token) : []
  const storeTimezone = getStoreTimezone()

  return (
    <AccountClient
      initialCustomer={customer}
      initialOrders={orders}
      storeTimezone={storeTimezone}
    />
  )
}
