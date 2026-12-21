import type { Metadata } from "next"
import { StaticPageView } from "@/components/StaticPageView"
import { loadStaticPage } from "@/lib/static-pages"

export function generateMetadata(): Metadata {
  const page = loadStaticPage("contact")
  return {
    title: page.title,
    description: page.description,
    alternates: { canonical: "/contact" },
  }
}

export default function ContactPage() {
  return <StaticPageView page={loadStaticPage("contact")} />
}
