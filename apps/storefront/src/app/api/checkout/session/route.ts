import { NextResponse } from "next/server"
import { fetchCheckoutSession, getActiveCartIdFromCookie } from "@/lib/checkout-server"

export async function GET() {
  const cartId = await getActiveCartIdFromCookie()
  if (!cartId) {
    return NextResponse.json(
      { checkout: null },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    )
  }

  const result = await fetchCheckoutSession(cartId)
  if (result.status === "not_found") {
    return NextResponse.json(
      { checkout: null },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    )
  }
  if (result.status === "error") {
    return NextResponse.json(
      { error: "Could not load checkout details. Please try again." },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    )
  }

  return NextResponse.json(
    { checkout: result.data },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  )
}
