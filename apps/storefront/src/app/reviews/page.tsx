import type { Metadata } from "next"
import nextDynamic from "next/dynamic"
import { JsonLd } from "@/components/JsonLd"
import { buildBreadcrumbListJsonLd, buildOrganizationJsonLd } from "@/lib/jsonld"
import { cachedBackendGetJson } from "@/lib/bff-request"
import { getBackendUrl, getPublishableKey, getStoreName, getStoreOrigin } from "@/lib/search"
import { Breadcrumbs } from "@/ui/Breadcrumbs"
import type { ShopReviewsHubPayload } from "./ReviewsHubClient"

const ReviewsHubClient = nextDynamic(() =>
  import("./ReviewsHubClient").then((m) => m.ReviewsHubClient)
)

export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "Customer reviews",
  description:
    "Customer reviews across our personalized gifts, printed apparel, and home decor.",
  alternates: {
    canonical: "/reviews",
  },
}

const EMPTY_HUB: ShopReviewsHubPayload = {
  summary: {
    average: null,
    count: 0,
    breakdown: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
  },
  real_summary: {
    average: null,
    count: 0,
    breakdown: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
  },
  by_product_type: [],
  topics: [],
  reviews: [],
  page: 1,
  limit: 10,
  total: 0,
  total_pages: 1,
  has_more: false,
}

async function fetchInitialShopReviews(): Promise<ShopReviewsHubPayload> {
  const headers: Record<string, string> = {
    Accept: "application/json",
  }
  const pk = getPublishableKey()
  if (pk) headers["x-publishable-api-key"] = pk
  try {
    return await cachedBackendGetJson<ShopReviewsHubPayload>(
      `${getBackendUrl()}/store/pod/reviews?page=1&limit=10`,
      { revalidate: 120, tags: ["reviews"], headers }
    )
  } catch {
    return EMPTY_HUB
  }
}

export default async function ReviewsPage() {
  const initialData = await fetchInitialShopReviews()
  const storeName = getStoreName()
  const origin = getStoreOrigin()
  const breadcrumbs = [{ label: "Home", href: "/" }, { label: "Customer reviews" }]

  // Emit Organization AggregateRating ONLY when real (non-demo) approved reviews exist
  const orgLd = buildOrganizationJsonLd({
    storeName,
    origin,
    realRating: initialData.real_summary.average,
    realReviewCount: initialData.real_summary.count,
  })

  return (
    <>
      <JsonLd data={orgLd} />
      <JsonLd data={buildBreadcrumbListJsonLd(breadcrumbs, origin, "/reviews")} />
      <div style={{ maxWidth: 1280, margin: "0 auto", padding: "var(--space-4) var(--space-4) 0" }}>
        <Breadcrumbs items={breadcrumbs} />
      </div>
      <ReviewsHubClient initialData={initialData} />
    </>
  )
}
