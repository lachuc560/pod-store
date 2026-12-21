import type { Metadata } from "next"
import nextDynamic from "next/dynamic"
import { getCurrentCustomerServer } from "@/lib/account-server"
import { fetchProductDetail } from "@/lib/product"
import { getCatalogSiteData } from "@/lib/site-data"
import { Breadcrumbs } from "@/ui/Breadcrumbs"

const SupportPageClient = nextDynamic(() =>
  import("./SupportPageClient").then((m) => m.SupportPageClient)
)

export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "Customer support",
  description:
    "Submit a support ticket for order status, personalization changes, damaged items, returns, or reporting a design.",
  alternates: {
    canonical: "/support",
  },
}

export default async function SupportPage({
  searchParams,
}: {
  searchParams: Promise<{ topic?: string; product?: string; order?: string; order_number?: string }>
}) {
  const sp = await searchParams
  const initialTopic = typeof sp.topic === "string" ? sp.topic.trim().toLowerCase() : ""
  const productHandle = typeof sp.product === "string" ? sp.product.trim() : ""
  const initialOrder =
    typeof sp.order === "string" && sp.order.trim()
      ? sp.order.trim()
      : typeof sp.order_number === "string"
        ? sp.order_number.trim()
        : ""

  const [{ site }, customer, productRes] = await Promise.all([
    Promise.resolve(getCatalogSiteData()),
    getCurrentCustomerServer(),
    productHandle ? fetchProductDetail(productHandle) : Promise.resolve(null),
  ])

  const productTitle = productRes && productRes.ok ? productRes.data.product.title : null
  const breadcrumbs = [{ label: "Home", href: "/" }, { label: "Support" }]

  return (
    <>
      <div style={{ maxWidth: 960, margin: "0 auto", padding: "var(--space-4) var(--space-4) 0" }}>
        <Breadcrumbs items={breadcrumbs} />
      </div>
      <SupportPageClient
        initialTopic={initialTopic}
        initialOrderNumber={initialOrder}
        initialEmail={customer?.email ?? ""}
        productHandle={productHandle || null}
        productTitle={productTitle}
        replyTimeLine={site.support?.replyTime ?? null}
        replyTimePlaceholder={Boolean(site.support?.placeholder)}
      />
    </>
  )
}
