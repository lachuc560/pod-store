import type { Metadata } from "next"
import { ReviewSubmitClient } from "./ReviewSubmitClient"

export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "Write a Review",
  robots: { index: false, follow: false },
}

export default async function ReviewPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>
}) {
  const sp = await searchParams
  const rawToken = Array.isArray(sp.token) ? sp.token[0] : sp.token
  const token = typeof rawToken === "string" ? rawToken.trim() : ""
  return <ReviewSubmitClient token={token} />
}
