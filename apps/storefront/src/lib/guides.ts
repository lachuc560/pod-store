import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { extname, join, resolve, sep } from "node:path"
import { getDataImgDir, MIME_BY_EXT } from "./image-cache"
import { parseInlineMarkdown, type InlineToken, type MarkdownBlock } from "./static-pages"

export interface GiftGuideSummary {
  slug: string
  title: string
  description: string
  date: string
  cover: string
  coverAlt: string
  tags: string[]
  isDraft: boolean
  draftNotice: string | null
  wordCount: number
}

export interface ParsedGiftGuide extends GiftGuideSummary {
  blocks: MarkdownBlock[]
}

function getGuidesDir(): string {
  return resolve(process.cwd(), "../../data/guides")
}

function parseFrontMatter(raw: string): {
  meta: Record<string, string | string[]>
  body: string
} {
  const normalized = raw.replace(/\r\n/g, "\n")
  if (!normalized.startsWith("---\n")) {
    return { meta: {}, body: normalized }
  }
  const endIdx = normalized.indexOf("\n---", 4)
  if (endIdx === -1) {
    return { meta: {}, body: normalized }
  }

  const fmText = normalized.slice(4, endIdx)
  const body = normalized.slice(endIdx + 4).replace(/^\n+/, "")
  const meta: Record<string, string | string[]> = {}

  for (const line of fmText.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#")) continue
    const colonIdx = trimmed.indexOf(":")
    if (colonIdx === -1) continue
    const key = trimmed.slice(0, colonIdx).trim()
    const val = trimmed.slice(colonIdx + 1).trim()
    if (val.startsWith("[") && val.endsWith("]")) {
      const inner = val.slice(1, -1)
      meta[key] = inner
        .split(",")
        .map((s) => s.trim().replace(/^["']|["']$/g, ""))
        .filter(Boolean)
    } else {
      meta[key] = val.replace(/^["']|["']$/g, "")
    }
  }

  return { meta, body }
}

export function parseGiftGuideMarkdown(slug: string, raw: string): ParsedGiftGuide {
  const { meta, body } = parseFrontMatter(raw)
  const lines = body.split("\n")
  let startIdx = 0
  let isDraft = false
  let draftNotice: string | null = null

  const firstNonEmpty = lines.findIndex((l) => l.trim().length > 0)
  if (firstNonEmpty >= 0 && /^DRAFT:\s*/i.test(lines[firstNonEmpty].trim())) {
    isDraft = true
    draftNotice = lines[firstNonEmpty].trim()
    startIdx = firstNonEmpty + 1
  }

  let headingTitle = ""
  const blocks: MarkdownBlock[] = []
  let i = startIdx
  const proseWords: string[] = []

  while (i < lines.length) {
    const trimmed = lines[i].trim()
    if (!trimmed) {
      i += 1
      continue
    }
    if (trimmed.startsWith("# ") && !headingTitle && blocks.length === 0) {
      headingTitle = trimmed.slice(2).trim()
      proseWords.push(...headingTitle.split(/\s+/).filter(Boolean))
      i += 1
      continue
    }
    if (trimmed.startsWith("## ")) {
      const text = trimmed.slice(3).trim()
      blocks.push({ type: "h2", text })
      proseWords.push(...text.split(/\s+/).filter(Boolean))
      i += 1
      continue
    }
    if (trimmed.startsWith("### ")) {
      const text = trimmed.slice(4).trim()
      blocks.push({ type: "h3", text })
      proseWords.push(...text.split(/\s+/).filter(Boolean))
      i += 1
      continue
    }
    if (trimmed.startsWith("- ")) {
      const items: InlineToken[][] = []
      while (i < lines.length && lines[i].trim().startsWith("- ")) {
        const lineText = lines[i].trim().slice(2).trim()
        items.push(parseInlineMarkdown(lineText))
        proseWords.push(...lineText.split(/\s+/).filter(Boolean))
        i += 1
      }
      blocks.push({ type: "ul", items })
      continue
    }

    const paraLines: string[] = []
    while (
      i < lines.length &&
      lines[i].trim().length > 0 &&
      !lines[i].trim().startsWith("#") &&
      !lines[i].trim().startsWith("- ")
    ) {
      paraLines.push(lines[i].trim())
      i += 1
    }
    const paraText = paraLines.join(" ")
    blocks.push({ type: "p", tokens: parseInlineMarkdown(paraText) })
    proseWords.push(...paraText.split(/\s+/).filter(Boolean))
  }

  const title =
    (typeof meta.title === "string" && meta.title.trim()) ||
    headingTitle ||
    slug.replace(/-/g, " ")
  const description =
    (typeof meta.description === "string" && meta.description.trim()) ||
    `Practical tips for choosing personalized gifts: ${title}.`
  const date =
    (typeof meta.date === "string" && meta.date.trim()) || "2026-11-01"
  const cover = typeof meta.cover === "string" ? meta.cover.trim() : ""
  const coverAlt =
    (typeof meta.coverAlt === "string" && meta.coverAlt.trim()) || title
  const tags = Array.isArray(meta.tags)
    ? meta.tags.map((t) => t.toLowerCase())
    : typeof meta.tags === "string"
      ? meta.tags
          .split(",")
          .map((t) => t.trim().toLowerCase())
          .filter(Boolean)
      : []

  return {
    slug,
    title,
    description,
    date,
    cover,
    coverAlt,
    tags,
    isDraft,
    draftNotice,
    wordCount: proseWords.length,
    blocks,
  }
}

export function hasLoadableGuideCover(
  cover: string,
  imgDir = getDataImgDir()
): boolean {
  const clean = (cover || "").trim()
  if (!clean) return false
  if (clean.startsWith("/img/")) {
    const withoutQuery = clean.split("?")[0]
    const rel = withoutQuery.slice("/img/".length)
    if (!rel) return false
    const safePath = resolve(imgDir, ...rel.split("/"))
    if (!safePath.startsWith(imgDir + sep)) return false
    const ext = extname(safePath).toLowerCase()
    if (!MIME_BY_EXT[ext]) return false
    try {
      return existsSync(safePath) && statSync(safePath).size > 0
    } catch {
      return false
    }
  }
  return /^https?:\/\/[^/\s]+/i.test(clean)
}

export function loadAllGiftGuides(
  guidesDir = getGuidesDir(),
  options?: { requireLoadableCover?: boolean; imgDir?: string }
): ParsedGiftGuide[] {
  const requireLoadableCover = options?.requireLoadableCover ?? true
  const imgDir = options?.imgDir ?? getDataImgDir()
  try {
    const files = readdirSync(/*turbopackIgnore: true*/ guidesDir)
      .filter((f) => f.endsWith(".md"))
      .sort()
    const guides = files
      .map((file) => {
        const slug = file.slice(0, -3)
        const raw = readFileSync(join(/*turbopackIgnore: true*/ guidesDir, file), "utf8")
        return parseGiftGuideMarkdown(slug, raw)
      })
      .filter((guide) => !requireLoadableCover || hasLoadableGuideCover(guide.cover, imgDir))
    return guides.sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug))
  } catch {
    return []
  }
}

export function loadGiftGuideBySlug(
  slug: string,
  guidesDir = getGuidesDir()
): ParsedGiftGuide | null {
  if (!/^[a-z0-9-]+$/i.test(slug)) return null
  try {
    const raw = readFileSync(join(/*turbopackIgnore: true*/ guidesDir, `${slug}.md`), "utf8")
    return parseGiftGuideMarkdown(slug, raw)
  } catch {
    return null
  }
}
