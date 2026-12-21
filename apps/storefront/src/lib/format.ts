import { formatDateRange as formatDateRangeShared, formatShortDate } from "./dates"

const COUNTRY_NAMES: Record<string, string> = {
  US: "US",
  VN: "Vietnam",
  UK: "UK",
  GB: "UK",
  CA: "Canada",
  AU: "Australia",
  EU: "EU",
}

export function formatPriceUsd(amount: number): string {
  return `$${amount.toFixed(2)}`
}

export function formatCurrencyAmount(amount: number, currencyCode = "USD"): string {
  const code = (currencyCode || "USD").trim().toUpperCase()
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: code,
    }).format(amount)
  } catch {
    return `$${amount.toFixed(2)}`
  }
}

export function formatShipFrom(codes: string | string[] | null | undefined): string {
  if (!codes) return ""
  const rawList = Array.isArray(codes) ? codes : [codes]
  const labels: string[] = []
  const seen = new Set<string>()
  for (const code of rawList) {
    if (typeof code !== "string") continue
    const upper = code.trim().toUpperCase()
    if (!upper) continue
    const label = COUNTRY_NAMES[upper] || upper
    if (!seen.has(label)) {
      seen.add(label)
      labels.push(label)
    }
  }
  if (labels.length === 0) return ""
  return `Ships from ${labels.join(", ")}`
}

export function isApparelProductType(productType: string): boolean {
  return ["tshirt", "hoodie", "sweatshirt"].includes(productType.toLowerCase())
}

/** Kept for existing callers; delegates to the one date formatter in lib/dates.ts. */
export function formatIsoShortDate(iso: string): string {
  return formatShortDate(iso) ?? iso
}

/** Kept for existing callers; delegates to lib/dates.ts ("Dec 11 to Dec 18"). */
export function formatDateRange(startIso: string, endIso: string): string {
  return formatDateRangeShared(startIso, endIso) ?? ""
}

export function calculateSavingsPercent(
  price: number,
  compareAt: number | null | undefined
): number | null {
  if (typeof compareAt !== "number" || !Number.isFinite(compareAt)) return null
  if (compareAt <= price || price <= 0) return null
  const pct = Math.round(((compareAt - price) / compareAt) * 100)
  return pct > 0 ? pct : null
}

export function calculateSavingsAmount(
  price: number,
  compareAt: number | null | undefined
): number | null {
  if (typeof compareAt !== "number" || !Number.isFinite(compareAt)) return null
  if (compareAt <= price || price <= 0) return null
  const diff = Number((compareAt - price).toFixed(2))
  return diff > 0 ? diff : null
}
