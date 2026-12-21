import { type NextRequest, NextResponse } from "next/server"
import { buildStorefrontSecurityHeaders } from "@/lib/security-headers"

function parseOrigin(rawUrl: string | undefined): string | null {
  if (!rawUrl || !rawUrl.trim()) return null
  try {
    return new URL(rawUrl.trim()).origin
  } catch {
    return null
  }
}

export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64")
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim()
  const isHttps = forwardedProto === "https" || request.nextUrl.protocol === "https:"
  const mediaOrigin = parseOrigin(process.env.NEXT_PUBLIC_MEDIA_BASE_URL)

  const securityHeaders = buildStorefrontSecurityHeaders(nonce, {
    isDev: process.env.NODE_ENV === "development",
    isHttps,
    mediaOrigin,
  })

  const requestHeaders = new Headers(request.headers)
  requestHeaders.set("x-nonce", nonce)
  requestHeaders.set("Content-Security-Policy", securityHeaders["Content-Security-Policy"])

  const response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  })

  for (const [key, value] of Object.entries(securityHeaders)) {
    response.headers.set(key, value)
  }

  return response
}

export const config = {
  matcher: [
    {
      source: "/((?!api|_next/static|_next/image|favicon.ico|img/|fonts/|health|ready).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
}
