import type { Metadata } from "next"
import { StaticPageView } from "@/components/StaticPageView"
import { loadStaticPage } from "@/lib/static-pages"

export function generateMetadata(): Metadata {
  const page = loadStaticPage("privacy")
  return {
    title: page.title,
    description: page.description,
    alternates: { canonical: "/privacy" },
  }
}

export default function PrivacyPage() {
  return <StaticPageView page={loadStaticPage("privacy")} />
}
