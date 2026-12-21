import type { Metadata } from "next"
import { StaticPageView } from "@/components/StaticPageView"
import { loadStaticPage } from "@/lib/static-pages"

export function generateMetadata(): Metadata {
  const page = loadStaticPage("shipping")
  return {
    title: page.title,
    description: page.description,
    alternates: { canonical: "/shipping" },
  }
}

export default function ShippingPage() {
  return <StaticPageView page={loadStaticPage("shipping")} />
}
