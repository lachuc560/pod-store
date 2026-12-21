import type { Metadata } from "next"
import { StaticPageView } from "@/components/StaticPageView"
import { loadStaticPage } from "@/lib/static-pages"

export function generateMetadata(): Metadata {
  const page = loadStaticPage("terms")
  return {
    title: page.title,
    description: page.description,
    alternates: { canonical: "/terms" },
  }
}

export default function TermsPage() {
  return <StaticPageView page={loadStaticPage("terms")} />
}
