import {
  formatHolidayCutoff,
  holidayCutoffDeadline,
  type NextHolidayLike,
  pickHolidayCutoff,
} from "./holiday"
import { getCatalogSiteData } from "./site-data"

const DEFAULT_DAILY_CUTOFF_HOUR = 14

/** shipping.json fields the delivery estimate uses for the daily cut-off (read defensively). */
function readShippingCutoffFields(): { hour: unknown; zones: unknown } {
  const raw: object = getCatalogSiteData().shipping
  return {
    hour: "cutoff_hour" in raw ? raw.cutoff_hour : undefined,
    zones: "ship_from_timezones" in raw ? raw.ship_from_timezones : undefined,
  }
}

export interface StoreHolidayCutoffView {
  /** "Order by Dec 10 for delivery before Christmas" */
  text: string
  /** ISO instant the countdown runs to. */
  deadlineIso: string
  placeholder: boolean
}

/**
 * Server-side: the cut-off line and countdown deadline for the home hero, from the same
 * delivery estimates the listing chip and product card read. Null when no product carries
 * an open cut-off (the hero then shows no countdown rather than a made-up date).
 */
export function getStoreHolidayCutoffView(
  estimates: ReadonlyArray<
    { ship_from?: string; next_holiday?: NextHolidayLike | null } | null | undefined
  >,
  now: Date = new Date()
): StoreHolidayCutoffView | null {
  const cutoff = pickHolidayCutoff(estimates)
  if (!cutoff || !cutoff.canMakeIt) return null

  const { hour: rawHour, zones } = readShippingCutoffFields()
  const hour =
    typeof rawHour === "number" && Number.isInteger(rawHour) && rawHour >= 0 && rawHour <= 23
      ? rawHour
      : DEFAULT_DAILY_CUTOFF_HOUR

  // Ship-from of a product carrying this exact cut-off decides the clock it is measured on.
  const source = estimates.find(
    (e) =>
      e?.next_holiday?.order_by_date === cutoff.orderByDate &&
      e?.next_holiday?.name?.trim() === cutoff.name
  )
  const shipFrom = (source?.ship_from || "").trim().toUpperCase()
  const tz =
    zones && typeof zones === "object" && shipFrom in zones
      ? (zones as Record<string, unknown>)[shipFrom]
      : undefined
  if (typeof tz !== "string" || !tz) return null

  const deadline = holidayCutoffDeadline(cutoff, hour, tz)
  if (!deadline || deadline.getTime() <= now.getTime()) return null

  return {
    text: formatHolidayCutoff(cutoff),
    deadlineIso: deadline.toISOString(),
    placeholder: cutoff.placeholder,
  }
}

/**
 * After the last order day the hero must not keep promising a holiday gift in time. Null while
 * the cut-off is open or when no product carries a holiday.
 */
export function getPassedHolidayNote(
  estimates: ReadonlyArray<{ next_holiday?: NextHolidayLike | null } | null | undefined>
): string | null {
  const cutoff = pickHolidayCutoff(estimates)
  if (!cutoff || cutoff.canMakeIt) return null
  return `${formatHolidayCutoff(cutoff)}. Orders placed now arrive after ${cutoff.name}.`
}
