import type { Metadata } from "next"
import { RecoverCartClient } from "./RecoverCartClient"

export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "Your Saved Cart",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
}

export default async function RecoverCartPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>
}) {
  const sp = await searchParams
  const raw = Array.isArray(sp.token) ? sp.token[0] : sp.token
  return <RecoverCartClient token={typeof raw === "string" ? raw.trim() : ""} />
}
