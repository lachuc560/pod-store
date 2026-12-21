import { createHash } from "node:crypto"

export const ALLOWED_ANALYTICS_EVENTS = [
  "page_view",
  "search",
  "view_item",
  "add_to_cart",
  "begin_checkout",
  "purchase",
] as const

export type AnalyticsEventName = (typeof ALLOWED_ANALYTICS_EVENTS)[number]

const ALLOWED_EVENT_SET = new Set<string>(ALLOWED_ANALYTICS_EVENTS)

const BOT_UA_RE =
  /\b(bot|crawler|spider|slurp|bingpreview|lighthouse|chrome-lighthouse|headlesschrome|phantomjs|puppeteer|playwright|wget|curl|python-requests|python-urllib|go-http-client|axios|node-fetch|scrapy|semrush|ahrefs|mj12bot|dotbot|petalbot|yandex|baiduspider|facebookexternalhit|twitterbot|linkedinbot|whatsapp|telegrambot|uptimerobot|pingdom|datadog|monitoring)\b/i

export function isBotUserAgent(userAgent: string | null | undefined): boolean {
  if (!userAgent || typeof userAgent !== "string") return false
  const trimmed = userAgent.trim()
  if (!trimmed) return false
  return BOT_UA_RE.test(trimmed)
}

export function hashSessionId(rawSessionId: string): string {
  return createHash("sha256").update(`pod-session:${rawSessionId}`, "utf8").digest("hex")
}

export interface NormalizedAnalyticsEventInput {
  event_name: AnalyticsEventName
  product_id: string | null
  product_handle: string | null
  path: string | null
  metadata: Record<string, string | number | boolean> | null
}

function cleanOptionalId(value: unknown, maxLen: number): string | null {
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maxLen) return null
  return trimmed
}

function cleanPath(value: unknown): string | null {
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 300) return null
  if (!trimmed.startsWith("/")) return null
  return trimmed
}

function sanitizeMetadata(raw: unknown): Record<string, string | number | boolean> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const out: Record<string, string | number | boolean> = {}
  let count = 0
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= 16) break
    const key = k.trim()
    if (!key || key.length > 40 || !/^[a-zA-Z0-9_-]+$/.test(key)) continue
    if (typeof v === "string") {
      out[key] = v.trim().slice(0, 120)
      count += 1
    } else if (typeof v === "number" && Number.isFinite(v)) {
      out[key] = v
      count += 1
    } else if (typeof v === "boolean") {
      out[key] = v
      count += 1
    }
  }
  return count > 0 ? out : null
}

export function validateAnalyticsEventInput(raw: unknown):
  | { ok: true; data: NormalizedAnalyticsEventInput }
  | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "Event payload must be a JSON object." }
  }
  const obj = raw as Record<string, unknown>
  const eventName = typeof obj.event_name === "string" ? obj.event_name.trim() : ""
  if (!ALLOWED_EVENT_SET.has(eventName)) {
    return {
      ok: false,
      error: `Unsupported event_name. Allowed: ${ALLOWED_ANALYTICS_EVENTS.join(", ")}.`,
    }
  }

  const productId = cleanOptionalId(obj.product_id, 120)
  const productHandle = cleanOptionalId(obj.product_handle, 160)
  const path = cleanPath(obj.path)
  const metadata = sanitizeMetadata(obj.metadata)

  if ((eventName === "view_item" || eventName === "add_to_cart") && !productId && !productHandle) {
    return {
      ok: false,
      error: `${eventName} requires product_id or product_handle.`,
    }
  }

  return {
    ok: true,
    data: {
      event_name: eventName as AnalyticsEventName,
      product_id: productId,
      product_handle: productHandle,
      path,
      metadata,
    },
  }
}
