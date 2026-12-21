import type { Metadata } from "next"
import { getCatalogSiteData, getStoreTimezone } from "@/lib/site-data"
import { TrackOrderClient } from "./TrackOrderClient"

export const metadata: Metadata = {
  title: "Track your order",
  description: "Check production, shipping, and delivery status using your order number and email address.",
  // The emailed link carries a signed order token in `?t=`; never leak it to carrier sites.
  referrer: "no-referrer",
}

export default async function TrackOrderPage({
  searchParams,
}: {
  searchParams: Promise<{ order?: string; t?: string }>
}) {
  const sp = await searchParams
  const initialOrderNumber = typeof sp.order === "string" ? sp.order.trim() : ""
  const accessToken =
    typeof sp.t === "string" && /^v2\.\d{9,12}\.[a-f0-9]{64}$/.test(sp.t.trim()) ? sp.t.trim() : ""
  const storeTimezone = getStoreTimezone()
  const { site } = getCatalogSiteData()
  const windowRaw = (site as { cancellationWindow?: { minutes?: unknown } }).cancellationWindow
    ?.minutes
  const cancelWindowMinutes =
    typeof windowRaw === "number" && Number.isFinite(windowRaw) && windowRaw > 0
      ? windowRaw
      : null
  return (
    <TrackOrderClient
      initialOrderNumber={initialOrderNumber}
      accessToken={accessToken}
      storeTimezone={storeTimezone}
      cancelWindowMinutes={cancelWindowMinutes}
    />
  )
}
