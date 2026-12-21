import type { Metadata } from "next"
import {
  fetchBestsellerHits,
  ProductRowSection,
  readShopperCountry,
} from "@/components/ProductRowSection"
import { getCurrentCustomerServer } from "@/lib/account-server"
import { getCatalogSiteData, getFreeShippingThresholdUsd } from "@/lib/site-data"
import { WishlistClient } from "./WishlistClient"

export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "Saved items",
  description: "Review your saved personalized gifts, apparel, and home decor.",
  robots: { index: false, follow: true },
}

export default async function WishlistPage() {
  const { personalisedTypes } = getCatalogSiteData()
  const freeShippingThreshold = getFreeShippingThresholdUsd()
  const [customer, country] = await Promise.all([
    getCurrentCustomerServer(),
    readShopperCountry(),
  ])
  // Cached catalogue search; rendered only when the wishlist turns out empty.
  const bestsellers = await fetchBestsellerHits(5, country)

  return (
    <WishlistClient
      signedIn={Boolean(customer)}
      initialAccountWishlistIds={customer?.wishlist_ids || []}
      personalisedTypes={personalisedTypes}
      freeShippingThreshold={freeShippingThreshold}
      bestsellerRow={
        <ProductRowSection
          title="Best sellers to start with"
          headingId="wishlist-bestsellers-heading"
          hits={bestsellers}
          testId="wishlist-bestsellers"
        />
      }
    />
  )
}
