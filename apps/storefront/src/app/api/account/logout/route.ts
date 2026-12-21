import { NextResponse } from "next/server"
import { guardMutatingRequest } from "@/lib/api-guard"
import { buildSessionCookieOptions, CUSTOMER_TOKEN_COOKIE } from "@/lib/cookie-options"

export async function POST(req: Request) {
  const blocked = guardMutatingRequest(req, { expectedContentType: "none" })
  if (blocked) return blocked

  const response = NextResponse.json({ ok: true }, { status: 200 })
  response.cookies.set(CUSTOMER_TOKEN_COOKIE, "", {
    ...buildSessionCookieOptions(req),
    maxAge: 0,
  })
  return response
}
