import { readFileSync, statSync } from "node:fs"
import { join, resolve } from "node:path"

export interface DayRange {
  min: number
  max: number
}

export interface ShippingRateEntry {
  standard: number
  premium?: number
  currency: string
  placeholder?: boolean
}

export interface ShippingMethodConfig {
  code: string
  name: string
  description?: string
  transit_delta_min: number
  transit_delta_max: number
  placeholder?: boolean
}

export interface ShippingTable {
  placeholder?: boolean
  currency: string
  cutoff_hour?: number
  ship_from_timezones?: Record<string, string>
  default_transit_days?: DayRange
  rates?: Record<string, ShippingRateEntry>
  methods?: ShippingMethodConfig[]
  transit_days: Record<string, Record<string, DayRange>>
}

export interface DeliveryMethodEstimate {
  code: string
  name: string
  description: string
  price: number
  currency: string
  transit_days: DayRange
  production_dates: { start: string; end: string }
  shipped_dates: { start: string; end: string }
  arrival_dates: { start: string; end: string }
  placeholder: boolean
}

export interface SiteHoliday {
  name: string
  date: string
  placeholder?: boolean
}

export interface DeliveryEstimate {
  country: string
  ship_from: string
  production_days: DayRange
  transit_days: DayRange
  production_dates: { start: string; end: string }
  shipped_dates: { start: string; end: string }
  arrival_dates: { start: string; end: string }
  shipping_rate: {
    standard: number
    premium?: number
    currency: string
    placeholder: boolean
  } | null
  options?: DeliveryMethodEstimate[]
  next_holiday: {
    name: string
    holiday_date: string
    order_by_date: string
    can_make_it: boolean
    placeholder: boolean
  } | null
  placeholder: boolean
}

export interface ComputeDeliveryInput {
  shipFrom: string
  destinationCountry: string
  productionDaysMin: number
  productionDaysMax: number
  sourcePlaceholder?: boolean
  shippingTable?: ShippingTable
  holidays?: SiteHoliday[]
  nonWorkingDays?: string[]
  /** Days the workshop in one ship-from country is closed (data/site.json workshopClosures). */
  workshopClosures?: Record<string, string[]>
  now?: Date
}

const DEFAULT_SHIP_FROM_TZ: Record<string, string> = {
  US: "America/New_York",
  CA: "America/Toronto",
  GB: "Europe/London",
  AU: "Australia/Sydney",
  VN: "Asia/Ho_Chi_Minh",
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

function getDefaultDataDir(): string {
  return resolve(process.cwd(), "../../data")
}

let cachedShipping: { mtimeMs: number; data: ShippingTable } | null = null
let cachedSiteDelivery: {
  mtimeMs: number
  holidays: SiteHoliday[]
  nonWorkingDays: string[]
  workshopClosures: Record<string, string[]>
} | null = null

export function clearDeliveryCaches(): void {
  cachedShipping = null
  cachedSiteDelivery = null
}

export function loadShippingTable(dataDir = getDefaultDataDir()): ShippingTable {
  const filePath = join(dataDir, "shipping.json")
  const mtimeMs = statSync(filePath).mtimeMs
  if (dataDir === getDefaultDataDir() && cachedShipping && cachedShipping.mtimeMs === mtimeMs) {
    return cachedShipping.data
  }
  const parsed = JSON.parse(readFileSync(filePath, "utf8")) as ShippingTable
  if (dataDir === getDefaultDataDir()) {
    cachedShipping = { mtimeMs, data: parsed }
  }
  return parsed
}

function loadSiteDeliveryData(dataDir = getDefaultDataDir()): {
  holidays: SiteHoliday[]
  nonWorkingDays: string[]
  workshopClosures: Record<string, string[]>
} {
  const filePath = join(dataDir, "site.json")
  const mtimeMs = statSync(filePath).mtimeMs
  if (
    dataDir === getDefaultDataDir() &&
    cachedSiteDelivery &&
    cachedSiteDelivery.mtimeMs === mtimeMs
  ) {
    return {
      holidays: cachedSiteDelivery.holidays,
      nonWorkingDays: cachedSiteDelivery.nonWorkingDays,
      workshopClosures: cachedSiteDelivery.workshopClosures,
    }
  }
  const site = JSON.parse(readFileSync(filePath, "utf8")) as {
    holidays?: SiteHoliday[]
    nonWorkingDays?: string[]
    workshopClosures?: Record<string, unknown>
  }
  const holidays = Array.isArray(site.holidays) ? site.holidays : []
  const nonWorkingDays = Array.isArray(site.nonWorkingDays)
    ? site.nonWorkingDays.filter((d): d is string => typeof d === "string" && ISO_DATE_RE.test(d))
    : []
  const workshopClosures: Record<string, string[]> = {}
  for (const [country, days] of Object.entries(site.workshopClosures ?? {})) {
    if (!Array.isArray(days)) continue
    workshopClosures[country.toUpperCase()] = days.filter(
      (d): d is string => typeof d === "string" && ISO_DATE_RE.test(d)
    )
  }
  if (dataDir === getDefaultDataDir()) {
    cachedSiteDelivery = { mtimeMs, holidays, nonWorkingDays, workshopClosures }
  }
  return { holidays, nonWorkingDays, workshopClosures }
}

export function loadSiteHolidays(dataDir = getDefaultDataDir()): SiteHoliday[] {
  return loadSiteDeliveryData(dataDir).holidays
}

export function loadSiteNonWorkingDays(dataDir = getDefaultDataDir()): string[] {
  return loadSiteDeliveryData(dataDir).nonWorkingDays
}

export function parseIsoDate(iso: string): Date | null {
  const m = ISO_DATE_RE.exec(iso.trim())
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const dt = new Date(Date.UTC(y, mo - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return null
  }
  return dt
}

function toUtcDateOnly(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
}

export function formatIsoDate(date: Date): string {
  const y = date.getUTCFullYear()
  const m = String(date.getUTCMonth() + 1).padStart(2, "0")
  const d = String(date.getUTCDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

export function isBusinessDay(date: Date, nonWorkingDays?: ReadonlySet<string>): boolean {
  const dow = date.getUTCDay()
  if (dow === 0 || dow === 6) return false
  if (nonWorkingDays && nonWorkingDays.has(formatIsoDate(date))) return false
  return true
}

export function addBusinessDays(
  start: Date,
  businessDays: number,
  nonWorkingDays?: ReadonlySet<string>
): Date {
  const cur = toUtcDateOnly(start)
  let remaining = Math.max(0, Math.round(businessDays))
  while (remaining > 0) {
    cur.setUTCDate(cur.getUTCDate() + 1)
    if (isBusinessDay(cur, nonWorkingDays)) {
      remaining -= 1
    }
  }
  return cur
}

export function subtractBusinessDays(
  target: Date,
  businessDays: number,
  nonWorkingDays?: ReadonlySet<string>
): Date {
  const cur = toUtcDateOnly(target)
  let remaining = Math.max(0, Math.round(businessDays))
  while (remaining > 0) {
    cur.setUTCDate(cur.getUTCDate() - 1)
    if (isBusinessDay(cur, nonWorkingDays)) {
      remaining -= 1
    }
  }
  return cur
}

export function getLocalDateAndHour(
  now: Date,
  timeZone: string
): { date: Date; hour: number } {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  })
  const parts = fmt.formatToParts(now)
  const y = Number(parts.find((p) => p.type === "year")?.value ?? now.getUTCFullYear())
  const m = Number(parts.find((p) => p.type === "month")?.value ?? now.getUTCMonth() + 1)
  const d = Number(parts.find((p) => p.type === "day")?.value ?? now.getUTCDate())
  const hRaw = Number(parts.find((p) => p.type === "hour")?.value ?? now.getUTCHours())
  const hour = hRaw === 24 ? 0 : hRaw
  return {
    date: new Date(Date.UTC(y, m - 1, d)),
    hour,
  }
}

export function validateDayRange(range: DayRange, label: string): DayRange {
  if (
    !range ||
    typeof range.min !== "number" ||
    typeof range.max !== "number" ||
    !Number.isInteger(range.min) ||
    !Number.isInteger(range.max) ||
    range.min < 0 ||
    range.max < 0
  ) {
    throw new RangeError(`${label}: day range min and max must be non-negative integers`)
  }
  if (range.min > range.max) {
    throw new RangeError(`${label}: min (${range.min}) cannot be greater than max (${range.max})`)
  }
  return range
}

/**
 * Looks up transit days for an exact (shipFrom, destinationCountry) route.
 * Returns null if the route has no configured transit entry (never falls back to a default).
 */
export function lookupTransitDays(
  table: ShippingTable,
  shipFrom: string,
  destinationCountry: string
): DayRange | null {
  const from = shipFrom.trim().toUpperCase()
  const dest = destinationCountry.trim().toUpperCase()
  const fromRow = table.transit_days?.[from]
  if (!fromRow || !Object.prototype.hasOwnProperty.call(fromRow, dest)) {
    return null
  }
  const exact = fromRow[dest]
  if (!exact) return null
  return validateDayRange(exact, `transit_days.${from}.${dest}`)
}

/**
 * Computes the effective production start base date for an order placed on `localDate` at `localHour`.
 * If placed at or after `cutoffHour` (or on a non-business day), moves to the next business day
 * before production/transit business days are added.
 */
function effectiveOrderBaseDate(
  localDate: Date,
  localHour: number,
  cutoffHour: number,
  nonWorkingDays: ReadonlySet<string>
): Date {
  const base = toUtcDateOnly(localDate)
  if (localHour >= cutoffHour) {
    return addBusinessDays(base, 1, nonWorkingDays)
  }
  if (!isBusinessDay(base, nonWorkingDays)) {
    return addBusinessDays(base, 1, nonWorkingDays)
  }
  return base
}

/**
 * Finds the last calendar day whose latest arrival (when ordered before daily cutoff on that day)
 * is strictly at least one day before `holidayDate`. Production days are counted on the workshop's
 * calendar, transit days on the shop's.
 */
export function computeHolidayOrderByDate(
  holidayDate: Date,
  days: { productionMax: number; transitMax: number },
  nonWorkingDays: ReadonlySet<string>,
  workshopDaysOff: ReadonlySet<string> = nonWorkingDays
): Date {
  const holidayMs = toUtcDateOnly(holidayDate).getTime()
  const probe = toUtcDateOnly(holidayDate)
  probe.setUTCDate(probe.getUTCDate() - 1)

  for (let i = 0; i < 120; i += 1) {
    const base = effectiveOrderBaseDate(probe, 0, 24, workshopDaysOff)
    const latestShipped = addBusinessDays(base, days.productionMax, workshopDaysOff)
    const latestArrival = addBusinessDays(latestShipped, days.transitMax, nonWorkingDays)
    if (latestArrival.getTime() < holidayMs) {
      return toUtcDateOnly(probe)
    }
    probe.setUTCDate(probe.getUTCDate() - 1)
  }
  return subtractBusinessDays(holidayDate, days.productionMax + days.transitMax + 1, workshopDaysOff)
}

export function computeDeliveryEstimate(input: ComputeDeliveryInput): DeliveryEstimate | null {
  const table = input.shippingTable ?? loadShippingTable()
  const siteData =
    input.holidays !== undefined &&
    input.nonWorkingDays !== undefined &&
    input.workshopClosures !== undefined
      ? {
          holidays: input.holidays,
          nonWorkingDays: input.nonWorkingDays,
          workshopClosures: input.workshopClosures,
        }
      : loadSiteDeliveryData()
  const holidays = input.holidays ?? siteData.holidays
  const nonWorkingDays = new Set(input.nonWorkingDays ?? siteData.nonWorkingDays)

  const shipFrom = input.shipFrom.trim().toUpperCase()
  const country = input.destinationCountry.trim().toUpperCase()
  const closures = input.workshopClosures ?? siteData.workshopClosures
  const workshopDaysOff = new Set([...nonWorkingDays, ...(closures[shipFrom] ?? [])])

  const prodRange = validateDayRange(
    { min: input.productionDaysMin, max: input.productionDaysMax },
    "production_days"
  )
  if (prodRange.min < 1) {
    throw new RangeError("production_days.min must be at least 1")
  }

  const transit = lookupTransitDays(table, shipFrom, country)
  if (!transit) {
    // Route has no configured transit table entry -> return null so UI says confirmed at checkout
    return null
  }

  const cutoffHour =
    typeof table.cutoff_hour === "number" &&
    Number.isInteger(table.cutoff_hour) &&
    table.cutoff_hour >= 0 &&
    table.cutoff_hour <= 23
      ? table.cutoff_hour
      : 14

  const tz = table.ship_from_timezones?.[shipFrom] || DEFAULT_SHIP_FROM_TZ[shipFrom] || "UTC"
  const { date: localToday, hour: localHour } = getLocalDateAndHour(input.now ?? new Date(), tz)

  // Effective order processing day in supplier's local timezone after applying cutoff
  const orderBase = effectiveOrderBaseDate(localToday, localHour, cutoffHour, workshopDaysOff)

  const prodStart = addBusinessDays(orderBase, 1, workshopDaysOff)
  const prodEnd = addBusinessDays(orderBase, prodRange.max, workshopDaysOff)
  const shipStart = addBusinessDays(orderBase, prodRange.min, workshopDaysOff)
  const shipEnd = addBusinessDays(orderBase, prodRange.max, workshopDaysOff)
  const arrivalStart = addBusinessDays(shipStart, transit.min, nonWorkingDays)
  const arrivalEnd = addBusinessDays(shipEnd, transit.max, nonWorkingDays)

  const rateEntry = table.rates?.[country]
  const shippingRate =
    rateEntry && typeof rateEntry.standard === "number" && Number.isFinite(rateEntry.standard)
      ? {
          standard: Number(rateEntry.standard.toFixed(2)),
          ...(typeof rateEntry.premium === "number" && Number.isFinite(rateEntry.premium)
            ? { premium: Number(rateEntry.premium.toFixed(2)) }
            : {}),
          currency: rateEntry.currency.toUpperCase(),
          placeholder: Boolean(rateEntry.placeholder || table.placeholder),
        }
      : null

  const methodConfigs: ShippingMethodConfig[] =
    Array.isArray(table.methods) && table.methods.length > 0
      ? table.methods
      : [
          {
            code: "standard",
            name: "Standard Shipping",
            description: "Printed to order and shipped with tracking.",
            transit_delta_min: 0,
            transit_delta_max: 0,
            placeholder: Boolean(table.placeholder),
          },
        ]

  const deliveryOptions: DeliveryMethodEstimate[] = []
  if (rateEntry) {
    for (const m of methodConfigs) {
      const rawRate =
        m.code === "premium"
          ? rateEntry.premium
          : m.code === "standard"
            ? rateEntry.standard
            : undefined
      if (typeof rawRate !== "number" || !Number.isFinite(rawRate)) continue
      const mTransitMin = Math.max(1, transit.min + Math.trunc(m.transit_delta_min || 0))
      const mTransitMax = Math.max(
        mTransitMin,
        transit.max + Math.trunc(m.transit_delta_max || 0)
      )
      const mArrivalStart = addBusinessDays(shipStart, mTransitMin, nonWorkingDays)
      const mArrivalEnd = addBusinessDays(shipEnd, mTransitMax, nonWorkingDays)
      deliveryOptions.push({
        code: m.code,
        name: m.name,
        description: m.description || "",
        price: Number(rawRate.toFixed(2)),
        currency: rateEntry.currency.toUpperCase(),
        transit_days: { min: mTransitMin, max: mTransitMax },
        production_dates: { start: formatIsoDate(prodStart), end: formatIsoDate(prodEnd) },
        shipped_dates: { start: formatIsoDate(shipStart), end: formatIsoDate(shipEnd) },
        arrival_dates: { start: formatIsoDate(mArrivalStart), end: formatIsoDate(mArrivalEnd) },
        placeholder: Boolean(m.placeholder || rateEntry.placeholder || table.placeholder),
      })
    }
  }

  let nextHoliday: DeliveryEstimate["next_holiday"] = null
  const upcoming = holidays
    .map((h) => {
      const dt = parseIsoDate(h.date)
      return dt ? { ...h, dt } : null
    })
    .filter((h): h is SiteHoliday & { dt: Date } => h !== null && h.dt.getTime() >= localToday.getTime())
    .sort((a, b) => a.dt.getTime() - b.dt.getTime())

  if (upcoming.length > 0) {
    const h = upcoming[0]
    const orderBy = computeHolidayOrderByDate(
      h.dt,
      { productionMax: prodRange.max, transitMax: transit.max },
      nonWorkingDays,
      workshopDaysOff
    )
    nextHoliday = {
      name: h.name,
      holiday_date: formatIsoDate(h.dt),
      order_by_date: formatIsoDate(orderBy),
      can_make_it: arrivalEnd.getTime() < h.dt.getTime(),
      placeholder: Boolean(h.placeholder || table.placeholder || input.sourcePlaceholder),
    }
  }

  return {
    country,
    ship_from: shipFrom,
    production_days: { min: prodRange.min, max: prodRange.max },
    transit_days: { min: transit.min, max: transit.max },
    production_dates: { start: formatIsoDate(prodStart), end: formatIsoDate(prodEnd) },
    shipped_dates: { start: formatIsoDate(shipStart), end: formatIsoDate(shipEnd) },
    arrival_dates: { start: formatIsoDate(arrivalStart), end: formatIsoDate(arrivalEnd) },
    shipping_rate: shippingRate,
    ...(deliveryOptions.length > 0 ? { options: deliveryOptions } : {}),
    next_holiday: nextHoliday,
    placeholder: Boolean(input.sourcePlaceholder || table.placeholder),
  }
}

export function inferShippingMethodCode(optionName: string): "standard" | "premium" {
  const lower = optionName.toLowerCase()
  if (lower.includes("premium") || lower.includes("express") || lower.includes("priority")) {
    return "premium"
  }
  return "standard"
}
