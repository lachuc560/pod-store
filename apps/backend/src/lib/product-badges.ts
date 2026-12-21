import { existsSync, readFileSync, statSync } from "node:fs"
import { join, resolve } from "node:path"

export type ProductBadgeKind = "sample" | "bestseller" | "popular" | "new" | "seasonal"

export interface ProductBadge {
  kind: ProductBadgeKind
  label: string
}

export interface SeasonalBadgeConfig {
  label: string
  occasion: string
  startDate: string
  endDate: string
  placeholder?: boolean
}

export interface BadgesConfig {
  bestsellerMinOrders: number
  popularMinCarts: number
  newDays: number
  seasonal: SeasonalBadgeConfig[]
}

export interface BadgeCandidateInput {
  id: string
  product_type: string
  demo?: boolean
  orders_30d: number
  carts_7d: number
  published_at: number | null
  occasion?: string[]
}

export interface ColourSwatch {
  label: string
  color: string
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const DAY_MS = 24 * 60 * 60 * 1000

const DEFAULT_BADGES_CONFIG: BadgesConfig = {
  bestsellerMinOrders: 5,
  popularMinCarts: 5,
  newDays: 21,
  seasonal: [],
}

let cachedBadgesConfig: { path: string; mtimeMs: number; config: BadgesConfig } | null = null

export function clearBadgesConfigCache(): void {
  cachedBadgesConfig = null
}

function resolveSiteJsonPath(dataDir?: string): string | null {
  if (dataDir) {
    const p = join(dataDir, "site.json")
    return existsSync(p) ? p : null
  }
  const candidates = [
    resolve(process.cwd(), "../../data/site.json"),
    resolve(process.cwd(), "data/site.json"),
    resolve(__dirname, "../../../../../data/site.json"),
  ]
  for (const p of candidates) {
    if (existsSync(p)) return p
  }
  return null
}

function normalizeSeasonalEntries(raw: unknown): SeasonalBadgeConfig[] {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? [raw] : []
  const out: SeasonalBadgeConfig[] = []
  for (const item of list) {
    if (!item || typeof item !== "object") continue
    const obj = item as Record<string, unknown>
    const label = typeof obj.label === "string" ? obj.label.trim() : ""
    const occasion = typeof obj.occasion === "string" ? obj.occasion.trim().toLowerCase() : ""
    const startDate = typeof obj.startDate === "string" ? obj.startDate.trim() : ""
    const endDate = typeof obj.endDate === "string" ? obj.endDate.trim() : ""
    if (
      label.length > 0 &&
      occasion.length > 0 &&
      ISO_DATE_RE.test(startDate) &&
      ISO_DATE_RE.test(endDate) &&
      startDate <= endDate
    ) {
      out.push({
        label,
        occasion,
        startDate,
        endDate,
        placeholder: Boolean(obj.placeholder),
      })
    }
  }
  return out
}

export function loadBadgesConfig(dataDir?: string): BadgesConfig {
  const sitePath = resolveSiteJsonPath(dataDir)
  if (!sitePath) return { ...DEFAULT_BADGES_CONFIG }

  try {
    const mtimeMs = statSync(sitePath).mtimeMs
    if (
      !dataDir &&
      cachedBadgesConfig &&
      cachedBadgesConfig.path === sitePath &&
      cachedBadgesConfig.mtimeMs === mtimeMs
    ) {
      return cachedBadgesConfig.config
    }

    const parsed = JSON.parse(readFileSync(sitePath, "utf8")) as {
      badges?: {
        bestsellerMinOrders?: unknown
        popularMinCarts?: unknown
        newDays?: unknown
        seasonal?: unknown
      }
    }
    const b = parsed?.badges
    const bestsellerMinOrders = Number(b?.bestsellerMinOrders)
    const popularMinCarts = Number(b?.popularMinCarts)
    const newDays = Number(b?.newDays)

    const config: BadgesConfig = {
      bestsellerMinOrders:
        Number.isFinite(bestsellerMinOrders) && bestsellerMinOrders >= 1
          ? Math.floor(bestsellerMinOrders)
          : DEFAULT_BADGES_CONFIG.bestsellerMinOrders,
      popularMinCarts:
        Number.isFinite(popularMinCarts) && popularMinCarts >= 1
          ? Math.floor(popularMinCarts)
          : DEFAULT_BADGES_CONFIG.popularMinCarts,
      newDays:
        Number.isFinite(newDays) && newDays >= 1
          ? Math.floor(newDays)
          : DEFAULT_BADGES_CONFIG.newDays,
      seasonal: normalizeSeasonalEntries(b?.seasonal),
    }

    if (!dataDir) {
      cachedBadgesConfig = { path: sitePath, mtimeMs, config }
    }
    return config
  } catch {
    return { ...DEFAULT_BADGES_CONFIG }
  }
}

export function toUtcIsoDate(date: Date): string {
  const y = date.getUTCFullYear()
  const m = String(date.getUTCMonth() + 1).padStart(2, "0")
  const d = String(date.getUTCDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

export function isSeasonalBadgeActive(entry: SeasonalBadgeConfig, now = new Date()): boolean {
  const today = toUtcIsoDate(now)
  return today >= entry.startDate && today <= entry.endDate
}

/**
 * Computes which product IDs qualify for the Bestseller badge:
 * top 10 percent of their product_type by paid order lines in the last 30 days,
 * with at least `minOrders` paid order lines.
 */
export function computeBestsellerProductIds(
  items: ReadonlyArray<Pick<BadgeCandidateInput, "id" | "product_type" | "orders_30d">>,
  minOrders: number
): Set<string> {
  const threshold = Math.max(1, Math.floor(minOrders))
  const byType = new Map<string, Array<{ id: string; orders_30d: number }>>()

  for (const item of items) {
    const typeKey = (item.product_type || "").trim().toLowerCase()
    const list = byType.get(typeKey) ?? []
    list.push({ id: item.id, orders_30d: Math.max(0, Math.floor(item.orders_30d || 0)) })
    byType.set(typeKey, list)
  }

  const bestsellers = new Set<string>()
  for (const list of byType.values()) {
    if (list.length === 0) continue
    const topLimit = Math.max(1, Math.ceil(list.length * 0.1))
    const qualified = list
      .filter((entry) => entry.orders_30d >= threshold)
      .sort((a, b) => b.orders_30d - a.orders_30d || a.id.localeCompare(b.id))
    for (const entry of qualified.slice(0, topLimit)) {
      bestsellers.add(entry.id)
    }
  }

  return bestsellers
}

export function pickProductBadge(
  input: BadgeCandidateInput & { isBestseller: boolean },
  config: BadgesConfig,
  now = new Date()
): ProductBadge | null {
  if (input.demo) {
    return { kind: "sample", label: "Sample design" }
  }

  if (input.isBestseller && input.orders_30d >= config.bestsellerMinOrders) {
    return { kind: "bestseller", label: "Bestseller" }
  }

  if (input.carts_7d >= config.popularMinCarts) {
    return { kind: "popular", label: "Popular now" }
  }

  const nowMs = now.getTime()
  if (
    typeof input.published_at === "number" &&
    Number.isFinite(input.published_at) &&
    input.published_at > 0
  ) {
    const ageMs = nowMs - input.published_at
    if (ageMs >= -DAY_MS && ageMs <= config.newDays * DAY_MS) {
      return { kind: "new", label: "New" }
    }
  }

  const occasionSet = new Set(
    (input.occasion || []).map((o) => String(o).trim().toLowerCase()).filter(Boolean)
  )
  for (const entry of config.seasonal) {
    if (isSeasonalBadgeActive(entry, now) && occasionSet.has(entry.occasion)) {
      return { kind: "seasonal", label: entry.label }
    }
  }

  return null
}

export function computeBadgesForCatalog(
  items: ReadonlyArray<BadgeCandidateInput>,
  config: BadgesConfig = loadBadgesConfig(),
  now = new Date()
): Map<string, ProductBadge | null> {
  const bestsellers = computeBestsellerProductIds(items, config.bestsellerMinOrders)
  const result = new Map<string, ProductBadge | null>()
  for (const item of items) {
    result.set(
      item.id,
      pickProductBadge({ ...item, isBestseller: bestsellers.has(item.id) }, config, now)
    )
  }
  return result
}

const NAMED_SWATCH_HEX: Record<string, string> = {
  black: "#1f2328",
  white: "#ffffff",
  "heather grey": "#b5b9c0",
  "heather gray": "#b5b9c0",
  grey: "#9ba1a8",
  gray: "#9ba1a8",
  charcoal: "#3b4048",
  navy: "#1e3150",
  "forest green": "#234d3a",
  forest: "#234d3a",
  green: "#2d6a4f",
  olive: "#5f6b47",
  sand: "#d6c8b2",
  cream: "#f3ede0",
  natural: "#e7decb",
  ash: "#d8dce0",
  red: "#b81d24",
  berry: "#8c2f39",
  maroon: "#6b1d2f",
  pink: "#e5a4b4",
  blue: "#2b5b84",
  "royal blue": "#254e9b",
  "light blue": "#9ec5e8",
  yellow: "#e8c547",
  gold: "#c9a64b",
  silver: "#c8cdd2",
  purple: "#5b3e7a",
  orange: "#d96b27",
  brown: "#6e4b3a",
}

const HEX_COLOR_RE = /^#[0-9a-f]{3,8}$/i

export function extractColourSwatches(input: {
  optionAxes?: Array<{ name: string; values: string[] }> | null
  personaliserFields?: Array<{
    id?: string
    type?: string
    display?: string
    label?: string
    options?: Array<{ label?: string; value?: string }>
  }> | null
}): ColourSwatch[] {
  const swatches: ColourSwatch[] = []
  const seen = new Set<string>()

  const pushSwatch = (label: string, color: string) => {
    const cleanLabel = label.trim()
    const cleanColor = color.trim()
    if (!cleanLabel || !HEX_COLOR_RE.test(cleanColor)) return
    const key = `${cleanLabel.toLowerCase()}|${cleanColor.toLowerCase()}`
    if (seen.has(key)) return
    seen.add(key)
    swatches.push({ label: cleanLabel, color: cleanColor })
  }

  for (const axis of input.optionAxes || []) {
    const lower = (axis.name || "").trim().toLowerCase()
    if (lower === "colour" || lower === "color" || lower === "finish") {
      for (const value of axis.values || []) {
        const hex = NAMED_SWATCH_HEX[value.trim().toLowerCase()]
        if (hex) {
          pushSwatch(value, hex)
        }
      }
    }
  }

  if (swatches.length === 0) {
    for (const field of input.personaliserFields || []) {
      const idLower = (field.id || "").toLowerCase()
      const labelLower = (field.label || "").toLowerCase()
      const isColourField =
        field.display === "swatch" ||
        idLower === "ink" ||
        idLower.includes("color") ||
        idLower.includes("colour") ||
        labelLower.includes("ink") ||
        labelLower.includes("colour") ||
        labelLower.includes("color")
      if (!isColourField || !Array.isArray(field.options)) continue
      for (const opt of field.options) {
        const val = typeof opt.value === "string" ? opt.value.trim() : ""
        const lbl = typeof opt.label === "string" ? opt.label.trim() : val
        if (HEX_COLOR_RE.test(val)) {
          pushSwatch(lbl, val)
        } else {
          const mapped = NAMED_SWATCH_HEX[val.toLowerCase()] || NAMED_SWATCH_HEX[lbl.toLowerCase()]
          if (mapped) pushSwatch(lbl, mapped)
        }
      }
    }
  }

  return swatches
}

export function extractOptionHint(input: {
  optionAxes?: Array<{ name: string; values: string[] }> | null
  personaliserFields?: Array<{
    id?: string
    type?: string
    label?: string
    options?: Array<{ label?: string; value?: string }>
  }> | null
}): string | null {
  const hints: string[] = []

  for (const axis of input.optionAxes || []) {
    const lower = (axis.name || "").trim().toLowerCase()
    const count = Array.isArray(axis.values) ? axis.values.length : 0
    if (count <= 1) continue
    if (lower === "size") {
      hints.push(`${count} sizes`)
    } else if (lower === "finish") {
      hints.push(`${count} finishes`)
    }
  }

  for (const field of input.personaliserFields || []) {
    const idLower = (field.id || "").toLowerCase()
    const labelLower = (field.label || "").toLowerCase()
    const count = Array.isArray(field.options) ? field.options.length : 0
    if (count <= 1) continue
    if (idLower === "font" || labelLower.includes("lettering") || labelLower.includes("font")) {
      hints.push(`${count} lettering styles`)
      break
    }
  }

  return hints.length > 0 ? hints.slice(0, 2).join(", ") : null
}
