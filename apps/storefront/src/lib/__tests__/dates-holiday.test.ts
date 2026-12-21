import { describe, expect, it } from "vitest"
import {
  formatDateRange,
  formatMinutesLeft,
  formatShortDate,
  formatStoreShortDate,
  minutesLeftInWindow,
  normaliseDateRangeText,
  toStoreIsoDate,
  zonedWallTimeToInstant,
} from "../dates"
import { formatDateRange as legacyFormatDateRange, formatIsoShortDate } from "../format"
import {
  formatHolidayCutoff,
  formatNextHolidayCutoff,
  holidayCutoffDeadline,
  pickHolidayCutoff,
  toHolidayCutoff,
} from "../holiday"

describe("date formatting (lib/dates.ts)", () => {
  it("formats short dates and rejects invalid ones", () => {
    expect(formatShortDate("2026-12-11")).toBe("Dec 11")
    expect(formatShortDate("2027-01-04")).toBe("Jan 4")
    expect(formatShortDate("2026-13-01")).toBeNull()
    expect(formatShortDate("Dec 11")).toBeNull()
    expect(formatShortDate(null)).toBeNull()
  })

  it("writes ranges with 'to', never a hyphen", () => {
    expect(formatDateRange("2026-12-11", "2026-12-18")).toBe("Dec 11 to Dec 18")
    expect(formatDateRange("2026-12-28", "2027-01-04")).toBe("Dec 28 to Jan 4")
    expect(formatDateRange("2026-12-11", "2026-12-11")).toBe("Dec 11")
    expect(formatDateRange(null, "2026-12-18")).toBe("Dec 18")
    expect(formatDateRange("bad", "worse")).toBeNull()
    expect(formatDateRange("2026-12-11", "2026-12-18")).not.toContain("-")
  })

  it("keeps the legacy format.ts helpers on the same output", () => {
    expect(legacyFormatDateRange("2026-12-11", "2026-12-18")).toBe("Dec 11 to Dec 18")
    expect(formatIsoShortDate("2026-12-10")).toBe("Dec 10")
  })

  it("normalises hyphen and dash ranges in stored labels", () => {
    expect(normaliseDateRangeText("Estimated arrival Dec 11 - Dec 18")).toBe(
      "Estimated arrival Dec 11 to Dec 18"
    )
    expect(normaliseDateRangeText("Dec 11\u2013Dec 18")).toBe("Dec 11 to Dec 18")
    expect(normaliseDateRangeText("Standard - tracked")).toBe("Standard - tracked")
  })

  it("reads instants in the store time zone", () => {
    // 03:30 UTC on Dec 5 is still Dec 4 in Chicago.
    expect(toStoreIsoDate("2026-12-05T03:30:00Z", "America/Chicago")).toBe("2026-12-04")
    expect(formatStoreShortDate("2026-12-05T03:30:00Z", "America/Chicago")).toBe("Dec 4")
    expect(toStoreIsoDate("not a date", "America/Chicago")).toBeNull()
  })

  it("converts a wall-clock hour in a zone to an instant", () => {
    // 14:00 in New York on Dec 10 (EST, UTC-5) is 19:00 UTC.
    expect(zonedWallTimeToInstant("2026-12-10", 14, "America/New_York")?.toISOString()).toBe(
      "2026-12-10T19:00:00.000Z"
    )
    // Summer time (EDT, UTC-4).
    expect(zonedWallTimeToInstant("2026-07-01", 14, "America/New_York")?.toISOString()).toBe(
      "2026-07-01T18:00:00.000Z"
    )
    expect(zonedWallTimeToInstant("bad", 14, "America/New_York")).toBeNull()
  })

  it("counts minutes left in a window", () => {
    const placed = "2026-12-04T10:00:00Z"
    expect(minutesLeftInWindow(placed, 60, new Date("2026-12-04T10:13:00Z"))).toBe(47)
    expect(minutesLeftInWindow(placed, 60, new Date("2026-12-04T10:13:30Z"))).toBe(47)
    expect(minutesLeftInWindow(placed, 60, new Date("2026-12-04T11:00:00Z"))).toBe(0)
    expect(minutesLeftInWindow("bad", 60)).toBeNull()
    expect(formatMinutesLeft(47)).toBe("47 min left")
    expect(formatMinutesLeft(65)).toBe("1 hr 5 min left")
    expect(formatMinutesLeft(120)).toBe("2 hr left")
  })
})

describe("holiday cut-off (lib/holiday.ts)", () => {
  const christmas = (order_by_date: string, can_make_it = true) => ({
    next_holiday: {
      name: "Christmas",
      holiday_date: "2026-12-25",
      order_by_date,
      can_make_it,
    },
  })

  it("uses one wording for open and passed cut-offs", () => {
    const open = toHolidayCutoff(christmas("2026-12-10").next_holiday)
    expect(open).not.toBeNull()
    expect(formatHolidayCutoff(open!)).toBe("Order by Dec 10 for delivery before Christmas")
    expect(formatNextHolidayCutoff(christmas("2026-12-10", false).next_holiday)).toBe(
      "Standard shipping cut-off for Christmas (Dec 10) has passed"
    )
    expect(formatNextHolidayCutoff(null)).toBe("")
  })

  it("rejects malformed holiday data instead of inventing a date", () => {
    expect(toHolidayCutoff({ name: "Christmas", holiday_date: "2026-12-25" })).toBeNull()
    expect(
      toHolidayCutoff({ name: " ", holiday_date: "2026-12-25", order_by_date: "2026-12-10" })
    ).toBeNull()
    expect(
      toHolidayCutoff({
        name: "Christmas",
        holiday_date: "2026-12-25",
        order_by_date: "Dec 10",
      })
    ).toBeNull()
  })

  it("picks the earliest open order-by date for the nearest holiday", () => {
    const picked = pickHolidayCutoff([
      christmas("2026-12-10"),
      christmas("2026-12-08"),
      christmas("2026-12-01", false),
      null,
      { next_holiday: null },
      {
        next_holiday: {
          name: "Valentine's Day",
          holiday_date: "2027-02-14",
          order_by_date: "2027-01-30",
          can_make_it: true,
        },
      },
    ])
    expect(picked?.orderByDate).toBe("2026-12-08")
    expect(picked?.canMakeIt).toBe(true)
    expect(picked?.name).toBe("Christmas")
  })

  it("reports a passed cut-off when no product can make it", () => {
    const picked = pickHolidayCutoff([christmas("2026-12-10", false), christmas("2026-12-09", false)])
    expect(picked?.canMakeIt).toBe(false)
    expect(picked?.orderByDate).toBe("2026-12-09")
    expect(pickHolidayCutoff([])).toBeNull()
  })

  it("puts the countdown deadline at the daily cut-off hour in the ship-from zone", () => {
    const cutoff = toHolidayCutoff(christmas("2026-12-10").next_holiday)!
    expect(holidayCutoffDeadline(cutoff, 14, "America/New_York")?.toISOString()).toBe(
      "2026-12-10T19:00:00.000Z"
    )
  })
})
