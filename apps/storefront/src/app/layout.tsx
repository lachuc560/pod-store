import "@pod-store/tokens/tokens.css"
import "./globals.css"
import type { Metadata } from "next"
import { cookies } from "next/headers"
import { connection } from "next/server"
import type { ReactNode } from "react"
import { CartProvider } from "@/components/CartContext"
import { ClientOverlays } from "@/components/ClientOverlays"
import { ConsentBanner } from "@/components/ConsentBanner"
import { RegionDisplay } from "@/components/RegionDisplay"
import { SiteFooter } from "@/components/SiteFooter"
import { SiteHeader } from "@/components/SiteHeader"
import headerStyles from "@/components/SiteHeader.module.css"
import footerStyles from "@/components/SiteFooter.module.css"
import { getCurrentCustomerServer } from "@/lib/account-server"
import { COUNTRY_COOKIE_NAME, REGION_COOKIE_NAME } from "@/lib/cookie-options"
import { shouldShowDemoDataPill } from "@/lib/demo-data"
import { resolveSiteTrustItems, resolveTrendingChips } from "@/lib/mega-menu"
import { fetchStoreRegions, resolveActiveRegion } from "@/lib/regions"
import { fetchRecentApprovedReviews, getStoreName, getStoreOrigin } from "@/lib/search"
import { getCatalogSiteData } from "@/lib/site-data"

const storeName = getStoreName()

export const metadata: Metadata = {
  metadataBase: new URL(getStoreOrigin()),
  title: {
    default: `${storeName} | Personalized Gifts, Apparel, and Home Decor`,
    template: `%s | ${storeName}`,
  },
  description:
    "Personalized keepsake gifts, printed apparel, and custom home decor printed to order and shipped to the US.",
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  await connection()
  const { categories, site, trending } = getCatalogSiteData()
  const showDemoDataPill = shouldShowDemoDataPill(process.env, getStoreOrigin())
  const cookieStore = await cookies()
  const preferredCountry = cookieStore.get(COUNTRY_COOKIE_NAME)?.value ?? null
  const preferredRegionId = cookieStore.get(REGION_COOKIE_NAME)?.value ?? null

  const [recentReviews, regions, customer] = await Promise.all([
    fetchRecentApprovedReviews(1),
    fetchStoreRegions(),
    getCurrentCustomerServer(),
  ])
  const activeRegion = resolveActiveRegion(regions, {
    regionId: preferredRegionId,
    countryCode: preferredCountry,
  })

  const trustItems = resolveSiteTrustItems(site).map(({ icon, lead, detail }) => ({
    icon,
    lead,
    detail,
  }))
  const trendingChips = resolveTrendingChips(trending)
  const categoryGroups = categories.groups.map((g) => ({
    name: g.name,
    slug: g.slug,
    allHref: `/shop/${g.slug}`,
    hasPanel: g.types.length > 0,
  }))

  return (
    <html lang="en" data-signed-in={customer ? "1" : "0"}>
      <body>
        <CartProvider>
          <SiteHeader
            storeName={storeName}
            trustItems={trustItems}
            categoryGroups={categoryGroups}
            trendingTerms={trending.terms}
            trendingChips={trendingChips}
            approvedReviewCount={recentReviews.total_approved}
            currencyCode={activeRegion.currencyCode}
            regionSlot={
              regions.length > 1 ? (
                <RegionDisplay
                  regions={regions}
                  activeRegion={activeRegion}
                  variant="strip"
                  plainClassName={headerStyles.currencyTag}
                />
              ) : (
                <span className={headerStyles.currencyTag} data-testid="region-display-strip">
                  {activeRegion.label}
                </span>
              )
            }
            signedIn={Boolean(customer)}
            customerFirstName={customer?.first_name || null}
            initialWishlistIds={customer?.wishlist_ids || null}
          />
          <main id="main-content">{children}</main>
          <SiteFooter
            storeName={storeName}
            groups={site.footerGroups.map((g) => ({
              heading: g.heading,
              links: g.links.map(({ label, href }) => ({ label, href })),
            }))}
            paymentMarks={site.paymentMarks.items}
            trustItems={trustItems}
            currencyCode={activeRegion.currencyCode}
            regionName={activeRegion.regionName}
            regionSlot={
              regions.length > 1 ? (
                <RegionDisplay
                  regions={regions}
                  activeRegion={activeRegion}
                  variant="footer"
                  plainClassName={footerStyles.legal}
                />
              ) : (
                <span className={footerStyles.legal} data-testid="region-display-footer">
                  {activeRegion.label}
                </span>
              )
            }
            showDemoDataPill={showDemoDataPill}
          />
          <ConsentBanner />
          <ClientOverlays />
        </CartProvider>
      </body>
    </html>
  )
}
