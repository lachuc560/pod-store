import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"

export const STATIC_PAGE_SLUGS = [
  "about",
  "shipping",
  "returns",
  "privacy",
  "terms",
  "contact",
] as const

export type StaticPageSlug = (typeof STATIC_PAGE_SLUGS)[number]

export type InlineToken =
  | { type: "text"; value: string }
  | { type: "strong"; value: string }
  | { type: "link"; label: string; href: string }

export type MarkdownBlock =
  | { type: "h2"; text: string }
  | { type: "h3"; text: string }
  | { type: "p"; tokens: InlineToken[] }
  | { type: "ul"; items: InlineToken[][] }

export interface ParsedStaticPage {
  slug: StaticPageSlug
  title: string
  description: string
  isDraft: boolean
  draftNotice: string | null
  blocks: MarkdownBlock[]
}

function getPagesDir(): string {
  return resolve(process.cwd(), "../../data/pages")
}

export function parseInlineMarkdown(text: string): InlineToken[] {
  const tokens: InlineToken[] = []
  const pattern = /(\*\*[^*]+\*\*|\[[^\]]+\]\((?:\/[^)\s]*|https?:\/\/[^)\s]+)\))/g
  let lastIdx = 0
  let match: RegExpExecArray | null

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIdx) {
      tokens.push({ type: "text", value: text.slice(lastIdx, match.index) })
    }
    const raw = match[0]
    if (raw.startsWith("**") && raw.endsWith("**")) {
      tokens.push({ type: "strong", value: raw.slice(2, -2) })
    } else {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(raw)
      if (linkMatch) {
        tokens.push({ type: "link", label: linkMatch[1], href: linkMatch[2] })
      } else {
        tokens.push({ type: "text", value: raw })
      }
    }
    lastIdx = pattern.lastIndex
  }

  if (lastIdx < text.length) {
    tokens.push({ type: "text", value: text.slice(lastIdx) })
  }
  return tokens
}

export function parseStaticPageMarkdown(slug: StaticPageSlug, raw: string): ParsedStaticPage {
  const lines = raw.replace(/\r\n/g, "\n").split("\n")
  let startIdx = 0
  let isDraft = false
  let draftNotice: string | null = null

  const firstNonEmpty = lines.findIndex((l) => l.trim().length > 0)
  if (firstNonEmpty >= 0 && /^DRAFT:\s*/i.test(lines[firstNonEmpty].trim())) {
    isDraft = true
    draftNotice = lines[firstNonEmpty].trim()
    startIdx = firstNonEmpty + 1
  }

  let title = slug[0].toUpperCase() + slug.slice(1)
  let description = ""
  const blocks: MarkdownBlock[] = []

  let i = startIdx
  while (i < lines.length) {
    const trimmed = lines[i].trim()
    if (!trimmed) {
      i += 1
      continue
    }

    if (trimmed.startsWith("# ") && blocks.length === 0) {
      title = trimmed.slice(2).trim()
      i += 1
      continue
    }

    if (trimmed.startsWith("## ")) {
      blocks.push({ type: "h2", text: trimmed.slice(3).trim() })
      i += 1
      continue
    }

    if (trimmed.startsWith("### ")) {
      blocks.push({ type: "h3", text: trimmed.slice(4).trim() })
      i += 1
      continue
    }

    if (trimmed.startsWith("- ")) {
      const items: InlineToken[][] = []
      while (i < lines.length && lines[i].trim().startsWith("- ")) {
        items.push(parseInlineMarkdown(lines[i].trim().slice(2).trim()))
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
    if (!description) {
      description = paraText.replace(/\*\*/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").slice(0, 160)
    }
    blocks.push({ type: "p", tokens: parseInlineMarkdown(paraText) })
  }

  return {
    slug,
    title,
    description: description || `${title} information for our store.`,
    isDraft,
    draftNotice,
    blocks,
  }
}

export function loadStaticPage(slug: StaticPageSlug): ParsedStaticPage {
  const filePath = join(getPagesDir(), `${slug}.md`)
  const raw = readFileSync(filePath, "utf8")
  return parseStaticPageMarkdown(slug, raw)
}
