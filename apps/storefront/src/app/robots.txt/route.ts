import { NextResponse } from "next/server"
import { getStoreOrigin } from "@/lib/search"

export async function GET() {
  const origin = getStoreOrigin()
  const lines = [
    "User-agent: *",
    "Allow: /",
    "Disallow: /cart",
    "Disallow: /checkout",
    "Disallow: /account",
    "Disallow: /search",
    "Disallow: /api/",
    "Disallow: /order/",
    "Disallow: /track-order",
    "Disallow: /review",
    "Disallow: /unsubscribe",
    "Disallow: /recover-cart",
    "Disallow: /dev/",
    "Disallow: /*?*",
    "",
    `Sitemap: ${origin}/sitemap.xml`,
    "",
  ]

  return new NextResponse(lines.join("\n"), {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  })
}
