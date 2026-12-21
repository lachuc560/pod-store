/**
 * The holiday order-by (cut-off) date and the one sentence every surface uses to show it.
 *
 * Source of the date: the backend delivery estimate (apps/backend/src/lib/delivery-estimate.ts,
 * computeHolidayOrderByDate). It derives the last order day for standard shipping from the
 * product's production days, the standard transit days in data/shipping.json, the store's
 * non-working days and the holiday date in data/site.json `holidays` (marked placeholder
 * until the owner confirms). The storefront never invents or hardcodes a cut-off: it reads
 * `next_holiday` from those estimates, picks with pickHolidayCutoff and words it with
 * formatHolidayCutoff, so the home hero, listing chip and product delivery card agree.
 *
 * Client-safe: no Node APIs.
 */

import { formatShortDate, zonedWallTimeToInstant } from "./dates"

export interface NextHolidayLike {
  name?: string | null
  holiday_date?: string | null
  order_by_date?: string | null
  can_make_it?: boolean | null
  placeholder?: boolean | null
}

export interface HolidayCutoff {
  name: string
  holidayDate: string
  orderByDate: string
  canMakeIt: boolean
  placeholder: boolean
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** Validates a backend `next_holiday` object. Missing or malformed fields mean no cut-off. */
export function toHolidayCutoff(nh: NextHolidayLike | null | undefined): HolidayCutoff | null {
  if (!nh) return null
  const name = typeof nh.name === "string" ? nh.name.trim() : ""
  const holidayDate = typeof nh.holiday_date === "string" ? nh.holiday_date.trim() : ""
  const orderByDate = typeof nh.order_by_date === "string" ? nh.order_by_date.trim() : ""
  if (!name || !ISO_DATE_RE.test(holidayDate) || !ISO_DATE_RE.test(orderByDate)) return null
  if (!formatShortDate(orderByDate) || !formatShortDate(holidayDate)) return null
  return {
    name,
    holidayDate,
    orderByDate,
    canMakeIt: nh.can_make_it === true,
    placeholder: nh.placeholder === true,
  }
}

/**
 * The store-wide cut-off for a set of products: the nearest holiday, and for it the earliest
 * order-by date among products that can still make it (the safe date for the whole set).
 * When no product can make it any more, returns that holiday with canMakeIt false.
 */
export function pickHolidayCutoff(
  estimates: ReadonlyArray<{ next_holiday?: NextHolidayLike | null } | null | undefined>
): HolidayCutoff | null {
  const all = estimates
    .map((e) => toHolidayCutoff(e?.next_holiday))
    .filter((c): c is HolidayCutoff => c !== null)
  if (all.length === 0) return null
  const nearestDate = all.reduce(
    (min, c) => (c.holidayDate < min ? c.holidayDate : min),
    all[0].holidayDate
  )
  const forHoliday = all.filter((c) => c.holidayDate === nearestDate)
  const open = forHoliday.filter((c) => c.canMakeIt)
  const pool = open.length > 0 ? open : forHoliday
  return pool.reduce((best, c) => (c.orderByDate < best.orderByDate ? c : best), pool[0])
}

/**
 * The one wording for the cut-off, everywhere:
 *   "Order by Dec 10 for delivery before Christmas"
 *   "Standard shipping cut-off for Christmas (Dec 10) has passed"
 */
export function formatHolidayCutoff(cutoff: HolidayCutoff): string {
  const date = formatShortDate(cutoff.orderByDate) ?? cutoff.orderByDate
  return cutoff.canMakeIt
    ? `Order by ${date} for delivery before ${cutoff.name}`
    : `Standard shipping cut-off for ${cutoff.name} (${date}) has passed`
}

/** Wording for one product's `next_holiday`, or an empty string when it is malformed. */
export function formatNextHolidayCutoff(nh: NextHolidayLike | null | undefined): string {
  const cutoff = toHolidayCutoff(nh)
  return cutoff ? formatHolidayCutoff(cutoff) : ""
}

/**
 * The moment ordering stops counting for the cut-off day: the daily order cut-off hour on the
 * order-by date, in the ship-from time zone (the same rule the delivery estimate applies).
 */
export function holidayCutoffDeadline(
  cutoff: HolidayCutoff,
  dailyCutoffHour: number,
  shipFromTimeZone: string
): Date | null {
  return zonedWallTimeToInstant(cutoff.orderByDate, dailyCutoffHour, shipFromTimeZone)
}
