import { type NextRequest, NextResponse } from "next/server"
import { productHref } from "@/lib/filters"
import { getStoreOrigin } from "@/lib/search"
import {
  buildCategorySitemapUrls,
  buildGuideSitemapUrls,
  buildStaticSitemapUrls,
  buildTopicSitemapUrls,
  fetchSitemapProducts,
  MAX_URLS_PER_SITEMAP,
  renderUrlSetXml,
} from "@/lib/sitemap"

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ name: string }> }
) {
  const { name } = await context.params
  const origin = getStoreOrigin()

  if (name === "categories.xml") {
    const xml = renderUrlSetXml(buildCategorySitemapUrls(origin))
    return xmlResponse(xml)
  }

  if (name === "topics.xml") {
    const xml = renderUrlSetXml(buildTopicSitemapUrls(origin))
    return xmlResponse(xml)
  }

  if (name === "static.xml") {
    const xml = renderUrlSetXml(buildStaticSitemapUrls(origin))
    return xmlResponse(xml)
  }

  if (name === "guides.xml") {
    const xml = renderUrlSetXml(buildGuideSitemapUrls(origin))
    return xmlResponse(xml)
  }

  const productChunkMatch = /^products-(\d+)\.xml$/.exec(name)
  if (productChunkMatch) {
    const chunkIndex = Number(productChunkMatch[1])
    const { products } = await fetchSitemapProducts()
    const totalChunks = Math.max(1, Math.ceil(products.length / MAX_URLS_PER_SITEMAP))
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= totalChunks) {
      return new NextResponse("Not Found", { status: 404 })
    }
    const start = chunkIndex * MAX_URLS_PER_SITEMAP
    const slice = products.slice(start, start + MAX_URLS_PER_SITEMAP)
    const xml = renderUrlSetXml(
      slice.map((p) => ({
        loc: `${origin}${productHref({ id: p.id, handle: p.handle })}`,
        lastmod: p.updated_at,
      }))
    )
    return xmlResponse(xml)
  }

  return new NextResponse("Not Found", { status: 404 })
}

function xmlResponse(xml: string): NextResponse {
  return new NextResponse(xml, {
    status: 200,
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=300, stale-while-revalidate=600",
    },
  })
}
