import type { Metadata } from "next"
import { StaticPageView } from "@/components/StaticPageView"
import { loadStaticPage } from "@/lib/static-pages"

export function generateMetadata(): Metadata {
  const page = loadStaticPage("returns")
  return {
    title: page.title,
    description: page.description,
    alternates: { canonical: "/returns" },
  }
}

export default function ReturnsPage() {
  return <StaticPageView page={loadStaticPage("returns")} />
}
