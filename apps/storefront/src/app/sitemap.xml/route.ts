import { NextResponse } from "next/server"
import { getStoreOrigin } from "@/lib/search"
import {
  fetchSitemapProducts,
  MAX_URLS_PER_SITEMAP,
  renderSitemapIndexXml,
  type SitemapUrlEntry,
} from "@/lib/sitemap"

export async function GET() {
  const origin = getStoreOrigin()
  const { products, generated_at } = await fetchSitemapProducts()
  const productChunks = Math.max(1, Math.ceil(products.length / MAX_URLS_PER_SITEMAP))

  const latestProductDate = products.reduce<string>(
    (acc, item) => (item.updated_at > acc ? item.updated_at : acc),
    generated_at
  )

  const sitemaps: SitemapUrlEntry[] = []
  for (let i = 0; i < productChunks; i++) {
    sitemaps.push({
      loc: `${origin}/sitemaps/products-${i}.xml`,
      lastmod: latestProductDate,
    })
  }
  sitemaps.push(
    { loc: `${origin}/sitemaps/categories.xml`, lastmod: generated_at },
    { loc: `${origin}/sitemaps/topics.xml`, lastmod: generated_at },
    { loc: `${origin}/sitemaps/guides.xml`, lastmod: generated_at },
    { loc: `${origin}/sitemaps/static.xml`, lastmod: generated_at }
  )

  return new NextResponse(renderSitemapIndexXml(sitemaps), {
    status: 200,
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=300, stale-while-revalidate=600",
    },
  })
}
