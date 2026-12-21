import { statSync } from "node:fs"
import { join, resolve } from "node:path"
import { buildBffAuthHeaders } from "./api-guard"
import { cachedBackendGetJson } from "./bff-request"
import { loadAllGiftGuides } from "./guides"
import { getBackendUrl, getPublishableKey, getStoreOrigin } from "./search"
import { getCatalogSiteData } from "./site-data"

export const MAX_URLS_PER_SITEMAP = 9000

export interface SitemapProductEntry {
  id: string
  handle: string
  product_type: string | null
  updated_at: string
}

export interface SitemapUrlEntry {
  loc: string
  lastmod?: string
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
}

export function renderSitemapIndexXml(entries: SitemapUrlEntry[]): string {
  const rows = entries
    .map((entry) => {
      const lastmod = entry.lastmod ? `<lastmod>${escapeXml(entry.lastmod)}</lastmod>` : ""
      return `  <sitemap><loc>${escapeXml(entry.loc)}</loc>${lastmod}</sitemap>`
    })
    .join("\n")
  return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows}\n</sitemapindex>\n`
}

export function renderUrlSetXml(entries: SitemapUrlEntry[]): string {
  const rows = entries
    .map((entry) => {
      const lastmod = entry.lastmod ? `<lastmod>${escapeXml(entry.lastmod)}</lastmod>` : ""
      return `  <url><loc>${escapeXml(entry.loc)}</loc>${lastmod}</url>`
    })
    .join("\n")
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows}\n</urlset>\n`
}

export async function fetchSitemapProducts(
  fetchImpl: typeof fetch = fetch
): Promise<{ products: SitemapProductEntry[]; generated_at: string }> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...buildBffAuthHeaders(),
  }
  const pk = getPublishableKey()
  if (pk) headers["x-publishable-api-key"] = pk

  try {
    let json: {
      products?: SitemapProductEntry[]
      generated_at?: string
    }
    if (fetchImpl === fetch) {
      const plain: Record<string, string> = { Accept: "application/json" }
      if (pk) plain["x-publishable-api-key"] = pk
      json = await cachedBackendGetJson(`${getBackendUrl()}/store/pod/sitemap-data`, {
        revalidate: 300,
        tags: ["sitemap", "catalog", "products"],
        headers: plain,
      })
    } else {
      const res = await fetchImpl(`${getBackendUrl()}/store/pod/sitemap-data`, {
        headers,
        next: { revalidate: 300, tags: ["sitemap", "catalog", "products"] },
      })
      if (!res.ok) {
        return { products: [], generated_at: new Date().toISOString() }
      }
      json = (await res.json()) as {
        products?: SitemapProductEntry[]
        generated_at?: string
      }
    }
    return {
      products: Array.isArray(json.products) ? json.products : [],
      generated_at: json.generated_at || new Date().toISOString(),
    }
  } catch {
    return { products: [], generated_at: new Date().toISOString() }
  }
}

export function buildCategorySitemapUrls(origin = getStoreOrigin()): SitemapUrlEntry[] {
  const { categories } = getCatalogSiteData()
  const lastmod = getDataFileIso("categories.json")
  const seen = new Set<string>()
  const urls: SitemapUrlEntry[] = []

  for (const group of categories.groups) {
    const groupLoc = `${origin}/shop/${encodeURIComponent(group.slug)}`
    if (!seen.has(groupLoc)) {
      seen.add(groupLoc)
      urls.push({ loc: groupLoc, lastmod })
    }
    for (const type of group.types) {
      const typeLoc = `${origin}/shop/${encodeURIComponent(type.type)}`
      if (!seen.has(typeLoc)) {
        seen.add(typeLoc)
        urls.push({ loc: typeLoc, lastmod })
      }
    }
  }
  return urls
}

export function buildTopicSitemapUrls(origin = getStoreOrigin()): SitemapUrlEntry[] {
  const { facets, site } = getCatalogSiteData()
  const lastmod = getDataFileIso("facets.json")
  const slugs = new Set<string>([
    ...facets.recipient,
    ...facets.occasion,
    ...facets.interest,
    ...facets.style,
  ])
  for (const t of site.topics) {
    if (t.href.startsWith("/explore/")) {
      slugs.add(t.href.slice("/explore/".length))
    }
  }
  for (const r of site.recipients) {
    if (r.href.startsWith("/explore/")) {
      slugs.add(r.href.slice("/explore/".length))
    }
  }

  return [...slugs]
    .filter(Boolean)
    .sort()
    .map((slug) => ({
      loc: `${origin}/explore/${encodeURIComponent(slug)}`,
      lastmod,
    }))
}

export function buildStaticSitemapUrls(origin = getStoreOrigin()): SitemapUrlEntry[] {
  const pagesDir = resolve(process.cwd(), "../../data/pages")
  const slugs = ["about", "shipping", "returns", "privacy", "terms", "contact"]
  const homeLastmod = getDataFileIso("site.json")
  const out: SitemapUrlEntry[] = [{ loc: `${origin}/`, lastmod: homeLastmod }]

  for (const slug of slugs) {
    let lastmod = homeLastmod
    try {
      lastmod = statSync(join(pagesDir, `${slug}.md`)).mtime.toISOString()
    } catch {
      // keep fallback mtime
    }
    out.push({ loc: `${origin}/${slug}`, lastmod })
  }
  return out
}

export function buildGuideSitemapUrls(origin = getStoreOrigin()): SitemapUrlEntry[] {
  const guides = loadAllGiftGuides()
  if (guides.length === 0) return []
  const latestDate = guides[0]?.date || new Date().toISOString().slice(0, 10)
  const urls: SitemapUrlEntry[] = [{ loc: `${origin}/guides`, lastmod: latestDate }]
  for (const g of guides) {
    urls.push({
      loc: `${origin}/guides/${encodeURIComponent(g.slug)}`,
      lastmod: g.date,
    })
  }
  return urls
}

function getDataFileIso(filename: string): string {
  try {
    const filePath = resolve(process.cwd(), "../../data", filename)
    return statSync(filePath).mtime.toISOString()
  } catch {
    return new Date().toISOString()
  }
}
