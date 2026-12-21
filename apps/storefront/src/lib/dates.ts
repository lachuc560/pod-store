/**
 * One place for every date a shopper reads: short dates, date ranges and store-time dates.
 * Ranges always read "Dec 11 to Dec 18"; a hyphen-minus is never used as a range dash.
 * Client-safe: no Node APIs. The store time zone comes from data/site.json via
 * getStoreTimezone() (server) and is passed in as an argument here.
 */

const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
]

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

export const DATE_RANGE_JOINER = " to "

/** "2026-12-11" -> "Dec 11". Returns null for anything that is not a real calendar date. */
export function formatShortDate(iso: string | null | undefined): string | null {
  if (typeof iso !== "string") return null
  const m = ISO_DATE_RE.exec(iso.trim())
  if (!m) return null
  const monthIdx = Number(m[2]) - 1
  const day = Number(m[3])
  const month = SHORT_MONTHS[monthIdx]
  if (!month || !Number.isInteger(day) || day < 1 || day > 31) return null
  return `${month} ${day}`
}

/**
 * "2026-12-11", "2026-12-18" -> "Dec 11 to Dec 18".
 * Equal dates collapse to one date; a missing side yields the other side alone;
 * nothing valid yields null.
 */
export function formatDateRange(
  startIso: string | null | undefined,
  endIso: string | null | undefined
): string | null {
  const start = formatShortDate(startIso)
  const end = formatShortDate(endIso)
  if (start && end) return start === end ? start : `${start}${DATE_RANGE_JOINER}${end}`
  return start || end || null
}

/**
 * Rewrites date ranges in text produced elsewhere (for example a stored delivery label
 * "Estimated arrival Dec 11 - Dec 18") to the house form "Dec 11 to Dec 18".
 */
export function normaliseDateRangeText(text: string): string {
  return text.replace(
    /\b((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}(?:, \d{4})?)\s*[-\u2013\u2014]\s*((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}(?:, \d{4})?)\b/g,
    `$1${DATE_RANGE_JOINER}$2`
  )
}

/** Calendar date ("YYYY-MM-DD") of an instant as seen in `timeZone`. Null for invalid input. */
export function toStoreIsoDate(instant: string | Date, timeZone: string): string | null {
  const d = instant instanceof Date ? instant : new Date(instant)
  if (Number.isNaN(d.getTime())) return null
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(d)
    const y = parts.find((p) => p.type === "year")?.value
    const m = parts.find((p) => p.type === "month")?.value
    const day = parts.find((p) => p.type === "day")?.value
    if (!y || !m || !day) return null
    return `${y}-${m}-${day}`
  } catch {
    return null
  }
}

/** An instant shown as "Dec 4" in the store time zone. */
export function formatStoreShortDate(instant: string | Date, timeZone: string): string | null {
  return formatShortDate(toStoreIsoDate(instant, timeZone))
}

/** Offset in minutes of `timeZone` from UTC at `instant` (positive east of UTC). */
function zoneOffsetMinutes(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(instant)
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? "0")
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour") === 24 ? 0 : get("hour"),
    get("minute"),
    get("second")
  )
  return Math.round((asUtc - instant.getTime()) / 60000)
}

/**
 * The instant at which the wall clock in `timeZone` reads `hour`:00 on calendar day `iso`.
 * Null for an invalid date, hour or zone.
 */
export function zonedWallTimeToInstant(iso: string, hour: number, timeZone: string): Date | null {
  const m = ISO_DATE_RE.exec(iso.trim())
  if (!m || !Number.isInteger(hour) || hour < 0 || hour > 24) return null
  const guess = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), hour)
  try {
    const first = guess - zoneOffsetMinutes(new Date(guess), timeZone) * 60000
    // Second pass settles days where the offset changes (daylight saving).
    const second = guess - zoneOffsetMinutes(new Date(first), timeZone) * 60000
    return new Date(second)
  } catch {
    return null
  }
}

/**
 * Whole minutes left in a window that opened at `openedAt` and lasts `windowMinutes`.
 * Returns 0 once the window has closed and null for invalid input.
 */
export function minutesLeftInWindow(
  openedAt: string | Date,
  windowMinutes: number,
  now: Date = new Date()
): number | null {
  const start = openedAt instanceof Date ? openedAt : new Date(openedAt)
  if (Number.isNaN(start.getTime()) || !Number.isFinite(windowMinutes) || windowMinutes <= 0) {
    return null
  }
  const leftMs = start.getTime() + windowMinutes * 60000 - now.getTime()
  if (leftMs <= 0) return 0
  return Math.ceil(leftMs / 60000)
}

/** "47 min left", "1 hr 5 min left". */
export function formatMinutesLeft(minutes: number): string {
  if (minutes >= 60) {
    const h = Math.floor(minutes / 60)
    const m = minutes % 60
    return m > 0 ? `${h} hr ${m} min left` : `${h} hr left`
  }
  return `${minutes} min left`
}
