import { NextResponse } from "next/server"
import { fetchCustomerOrders, getCustomerTokenFromCookies } from "@/lib/account-server"

export async function GET(req: Request) {
  const token = await getCustomerTokenFromCookies()
  if (!token) {
    return NextResponse.json({ error: "Sign in to view your orders." }, { status: 401 })
  }
  const orders = await fetchCustomerOrders(token, req.headers.get("x-forwarded-for"))
  return NextResponse.json({ orders }, { status: 200 })
}
