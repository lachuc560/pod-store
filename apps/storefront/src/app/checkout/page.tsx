import type { Metadata } from "next"
import nextDynamic from "next/dynamic"
import { cookies } from "next/headers"
import { getCurrentCustomerServer } from "@/lib/account-server"
import { enrichCart, retrieveBackendCart } from "@/lib/cart-server"
import {
  buildCheckoutPrefill,
  fetchCheckoutSession,
  stripPlaceholderMetadata,
} from "@/lib/checkout-server"
import {
  CART_COOKIE_NAME,
  COUNTRY_COOKIE_NAME,
  parseCartCookieRecord,
} from "@/lib/cookie-options"
import { getCatalogSiteData } from "@/lib/site-data"

const CheckoutClient = nextDynamic(() =>
  import("./CheckoutClient").then((m) => m.CheckoutClient)
)
const CheckoutEmpty = nextDynamic(() =>
  import("./CheckoutEmpty").then((m) => m.CheckoutEmpty)
)

export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "Checkout",
  robots: { index: false, follow: false },
}

export default async function CheckoutPage() {
  const store = await cookies()
  const cartId = parseCartCookieRecord(store.get(CART_COOKIE_NAME)?.value)?.cartId || null
  const country = store.get(COUNTRY_COOKIE_NAME)?.value?.trim() || "US"

  if (!cartId) {
    return <CheckoutEmpty />
  }

  // The session request recomputes quantity breaks and promotions before it reads totals,
  // so it runs first and the cart summary reads the refreshed cart.
  const sessionRes = await fetchCheckoutSession(cartId)
  const [cartRes, customer] = await Promise.all([
    retrieveBackendCart(cartId, country),
    getCurrentCustomerServer(),
  ])

  if (cartRes.status !== "ok" || !cartRes.data.cart.items?.length || sessionRes.status !== "ok") {
    return <CheckoutEmpty />
  }

  const enrichedCart = await enrichCart(cartRes.data)
  if (enrichedCart.items.length === 0) {
    return <CheckoutEmpty />
  }

  const isProd = process.env.NODE_ENV === "production"
  const clientCart = isProd ? stripPlaceholderMetadata(enrichedCart) : enrichedCart
  const clientSession = isProd ? stripPlaceholderMetadata(sessionRes.data) : sessionRes.data
  const { site } = getCatalogSiteData()
  const premiumShippingBenefit = site.delivery?.premiumBenefit?.trim() || null
  const prefill = buildCheckoutPrefill(sessionRes.data, customer)

  return (
    <CheckoutClient
      initialCart={clientCart}
      initialSession={clientSession}
      prefill={prefill}
      premiumShippingBenefit={premiumShippingBenefit}
    />
  )
}
