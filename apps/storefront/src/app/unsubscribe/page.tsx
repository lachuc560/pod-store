import type { Metadata } from "next"
import { currentRequestBffHeaders } from "@/lib/bff-request"
import { sendEmailPreference } from "@/lib/email-links-server"
import { UnsubscribeClient } from "./UnsubscribeClient"

export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "Email Preferences",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
}

/** Opening this page changes nothing: mail scanners open links too. */
export default async function UnsubscribePage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[]; confirm?: string | string[] }>
}) {
  const sp = await searchParams
  const raw = Array.isArray(sp.token) ? sp.token[0] : sp.token
  const token = typeof raw === "string" ? raw.trim() : ""
  const link = token
    ? await sendEmailPreference({ token, action: "check" }, await currentRequestBffHeaders())
    : "invalid"
  return <UnsubscribeClient token={token} link={link} asksToSubscribe={sp.confirm === "1"} />
}
