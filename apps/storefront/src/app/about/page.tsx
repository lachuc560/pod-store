import type { Metadata } from "next"
import { StaticPageView } from "@/components/StaticPageView"
import { loadStaticPage } from "@/lib/static-pages"

export function generateMetadata(): Metadata {
  const page = loadStaticPage("about")
  return {
    title: page.title,
    description: page.description,
    alternates: { canonical: "/about" },
  }
}

export default function AboutPage() {
  return <StaticPageView page={loadStaticPage("about")} />
}
