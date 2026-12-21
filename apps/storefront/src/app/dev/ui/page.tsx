import type { Metadata } from "next"
import { getStoreName } from "@/lib/search"
import { UiShowcaseClient } from "./UiShowcaseClient"

export const metadata: Metadata = {
  title: `UI Primitives | ${getStoreName()}`,
  description: "Component state matrix for internal design system review.",
  robots: { index: false, follow: false },
}

export default function DevUiPage() {
  return <UiShowcaseClient />
}
