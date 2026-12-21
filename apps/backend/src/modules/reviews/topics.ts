import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"

export interface ReviewTopicDefinition {
  slug: string
  label: string
  keywords: string[]
}

export interface ReviewTopicsConfig {
  topics: ReviewTopicDefinition[]
}

export interface MentionedTopicCount {
  slug: string
  label: string
  count: number
}

export interface ReviewSummaryStats {
  average: number | null
  count: number
  breakdown: Record<1 | 2 | 3 | 4 | 5, number>
}

let cachedTopics: ReviewTopicsConfig | null = null

function resolveTopicsPath(): string {
  const candidates = [
    resolve(process.cwd(), "../../data/review-topics.json"),
    resolve(process.cwd(), "data/review-topics.json"),
    resolve(__dirname, "../../../../../../data/review-topics.json"),
  ]
  for (const p of candidates) {
    if (existsSync(p)) return p
  }
  return candidates[0]
}

export function loadReviewTopicsConfig(forceReload = false): ReviewTopicsConfig {
  if (cachedTopics && !forceReload) return cachedTopics
  const filePath = resolveTopicsPath()
  const raw = JSON.parse(readFileSync(filePath, "utf8")) as ReviewTopicsConfig
  const topics = Array.isArray(raw?.topics)
    ? raw.topics.filter(
        (t) =>
          typeof t?.slug === "string" &&
          t.slug.trim().length > 0 &&
          typeof t?.label === "string" &&
          t.label.trim().length > 0 &&
          Array.isArray(t?.keywords)
      )
    : []
  cachedTopics = { topics }
  return cachedTopics
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function reviewMatchesKeywords(text: string, keywords: string[]): boolean {
  const normalized = text.toLowerCase()
  for (const kw of keywords) {
    const clean = kw.trim().toLowerCase()
    if (!clean) continue
    const re = new RegExp(`(^|[^a-z0-9])${escapeRegex(clean)}([^a-z0-9]|$)`, "i")
    if (re.test(normalized)) {
      return true
    }
  }
  return false
}

export function extractMatchingTopicSlugs(
  review: { title: string; body: string },
  config: ReviewTopicsConfig = loadReviewTopicsConfig()
): string[] {
  const combined = `${review.title || ""} ${review.body || ""}`
  const matched: string[] = []
  for (const topic of config.topics) {
    if (reviewMatchesKeywords(combined, topic.keywords)) {
      matched.push(topic.slug)
    }
  }
  return matched
}

export function getTopicLabelBySlug(
  slug: string,
  config: ReviewTopicsConfig = loadReviewTopicsConfig()
): string {
  return config.topics.find((t) => t.slug === slug)?.label || slug
}

export function reviewMatchesTopic(
  review: { title: string; body: string },
  topicSlug: string,
  config: ReviewTopicsConfig = loadReviewTopicsConfig()
): boolean {
  const topic = config.topics.find((t) => t.slug === topicSlug)
  if (!topic) return false
  return reviewMatchesKeywords(`${review.title} ${review.body}`, topic.keywords)
}

export function computeMentionedTopics(
  reviews: Array<{ title: string; body: string }>,
  config: ReviewTopicsConfig = loadReviewTopicsConfig()
): MentionedTopicCount[] {
  if (reviews.length === 0) return []
  const counts: MentionedTopicCount[] = []
  for (const topic of config.topics) {
    let count = 0
    for (const review of reviews) {
      if (reviewMatchesKeywords(`${review.title} ${review.body}`, topic.keywords)) {
        count += 1
      }
    }
    if (count > 0) {
      counts.push({ slug: topic.slug, label: topic.label, count })
    }
  }
  counts.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
  return counts
}

export function computeReviewSummary(
  reviews: Array<{ rating: number }>
): ReviewSummaryStats {
  const breakdown: Record<1 | 2 | 3 | 4 | 5, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }
  let sum = 0
  let count = 0

  for (const r of reviews) {
    const rounded = Math.round(Number(r.rating))
    if (rounded >= 1 && rounded <= 5) {
      breakdown[rounded as 1 | 2 | 3 | 4 | 5] += 1
      sum += rounded
      count += 1
    }
  }

  return {
    average: count > 0 ? Number((sum / count).toFixed(2)) : null,
    count,
    breakdown,
  }
}
