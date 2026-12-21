import { NextResponse } from "next/server"
import { buildMegaMenuData } from "@/lib/mega-menu"
import { fetchAllPublishedCatalogHits } from "@/lib/search"
import { getCatalogSiteData } from "@/lib/site-data"

export async function GET() {
  const { categories } = getCatalogSiteData()
  const includeDemoCatalog = process.env.DEMO_CATALOG === "1"
  const hits = await fetchAllPublishedCatalogHits()
  const groups = buildMegaMenuData(categories.groups, hits, { includeDemoCatalog })

  return NextResponse.json(
    { groups },
    {
      status: 200,
      headers: {
        "Cache-Control": "public, max-age=60, stale-while-revalidate=300",
      },
    }
  )
}
