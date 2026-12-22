import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
  addBusinessDays,
  computeDeliveryEstimate,
  formatIsoDate,
  subtractBusinessDays,
} from "../delivery-estimate"

const SAMPLE_TABLE = {
  placeholder: true,
  currency: "USD",
  cutoff_hour: 14,
  ship_from_timezones: { US: "America/New_York" },
  rates: {
    US: { standard: 5.95, currency: "USD", placeholder: true },
  },
  transit_days: {
    US: { US: { min: 3, max: 6 } },
  },
}

describe("delivery-estimate", () => {
  it("adds and subtracts business days skipping weekends and nonWorkingDays (A38)", () => {
    const fri = new Date("2026-12-04T12:00:00Z")
    expect(formatIsoDate(addBusinessDays(fri, 1))).toBe("2026-12-07") // Monday
    expect(formatIsoDate(addBusinessDays(fri, 5))).toBe("2026-12-11") // Next Friday

    // Skip an explicit non-working Monday (2026-12-07)
    const nonWorking = new Set(["2026-12-07"])
    expect(formatIsoDate(addBusinessDays(fri, 1, nonWorking))).toBe("2026-12-08")

    const xmas = new Date("2026-12-25T00:00:00Z")
    expect(formatIsoDate(subtractBusinessDays(xmas, 5))).toBe("2026-12-18")
  })

  it("counts production, but not transit, around a workshop closure", () => {
    const estimate = (workshopClosures?: Record<string, string[]>) =>
      computeDeliveryEstimate({
        shipFrom: "VN",
        destinationCountry: "US",
        productionDaysMin: 1,
        productionDaysMax: 3,
        now: new Date("2027-02-02T01:00:00Z"), // Tuesday morning in Vietnam
        shippingTable: { ...SAMPLE_TABLE, transit_days: { VN: { US: { min: 7, max: 12 } } } },
        nonWorkingDays: [],
        holidays: [{ name: "Mother's Day", date: "2027-05-09", placeholder: true }],
        workshopClosures,
      })!
    const tet = ["2027-02-04", "2027-02-05", "2027-02-08", "2027-02-09", "2027-02-10"]

    const open = estimate({})
    const closed = estimate({ VN: tet })
    expect(open.shipped_dates).toEqual({ start: "2027-02-03", end: "2027-02-05" })
    expect(closed.shipped_dates).toEqual({ start: "2027-02-03", end: "2027-02-12" })
    // The first parcel is on its way before the closure, so its arrival does not move.
    expect(closed.arrival_dates.start).toBe(open.arrival_dates.start)
    expect(closed.arrival_dates.end).toBe("2027-03-02")
    expect(closed.next_holiday!.order_by_date).toBe(open.next_holiday!.order_by_date)
    // Leaving closures out must fall back to data/site.json, never to "always open".
    const site = JSON.parse(readFileSync(join(__dirname, "../../../../../data/site.json"), "utf8"))
    expect(estimate()).toEqual(estimate(site.workshopClosures))
    // Another country's closure changes nothing.
    expect(estimate({ CN: tet })).toEqual(open)
  })

  it("computes dates in supplier timezone with daily cutoff hour and holiday order-by strictly before holiday (A39, A40)", () => {
    // 2026-12-03 10:00 America/New_York (15:00Z) -> before 14:00 cutoff
    const beforeCutoff = computeDeliveryEstimate({
      shipFrom: "US",
      destinationCountry: "US",
      productionDaysMin: 2,
      productionDaysMax: 4,
      sourcePlaceholder: true,
      now: new Date("2026-12-03T15:00:00Z"),
      shippingTable: SAMPLE_TABLE,
      nonWorkingDays: ["2026-12-25"],
      holidays: [{ name: "Christmas", date: "2026-12-25", placeholder: true }],
    })

    expect(beforeCutoff).not.toBeNull()
    expect(beforeCutoff!.country).toBe("US")
    expect(beforeCutoff!.ship_from).toBe("US")
    expect(beforeCutoff!.shipped_dates.start).toBe("2026-12-07")
    expect(beforeCutoff!.shipped_dates.end).toBe("2026-12-09")
    expect(beforeCutoff!.arrival_dates.start).toBe("2026-12-10")
    expect(beforeCutoff!.arrival_dates.end).toBe("2026-12-17")
    expect(beforeCutoff!.shipping_rate).toEqual({
      standard: 5.95,
      currency: "USD",
      placeholder: true,
    })

    // Latest arrival if ordered on order_by_date must be strictly < 2026-12-25 (at least 1 day before holiday!)
    expect(beforeCutoff!.next_holiday).not.toBeNull()
    expect(beforeCutoff!.next_holiday!.order_by_date).toBe("2026-12-10")
    const verifyOnOrderBy = computeDeliveryEstimate({
      shipFrom: "US",
      destinationCountry: "US",
      productionDaysMin: 2,
      productionDaysMax: 4,
      now: new Date("2026-12-10T15:00:00Z"), // 10:00 EST, before cutoff
      shippingTable: SAMPLE_TABLE,
      nonWorkingDays: ["2026-12-25"],
      holidays: [{ name: "Christmas", date: "2026-12-25", placeholder: true }],
    })
    expect(verifyOnOrderBy!.arrival_dates.end).toBe("2026-12-24")
    expect(verifyOnOrderBy!.next_holiday!.can_make_it).toBe(true)

    // Ordering 1 day later (2026-12-11) arrives AFTER Dec 24 -> cannot make it
    const verifyDayAfter = computeDeliveryEstimate({
      shipFrom: "US",
      destinationCountry: "US",
      productionDaysMin: 2,
      productionDaysMax: 4,
      now: new Date("2026-12-11T15:00:00Z"),
      shippingTable: SAMPLE_TABLE,
      nonWorkingDays: ["2026-12-25"],
      holidays: [{ name: "Christmas", date: "2026-12-25", placeholder: true }],
    })
    expect(verifyDayAfter!.next_holiday!.can_make_it).toBe(false)

    // After 14:00 EST cutoff (20:00Z = 15:00 EST) pushes schedule by 1 business day
    const afterCutoff = computeDeliveryEstimate({
      shipFrom: "US",
      destinationCountry: "US",
      productionDaysMin: 2,
      productionDaysMax: 4,
      now: new Date("2026-12-03T20:00:00Z"),
      shippingTable: SAMPLE_TABLE,
      nonWorkingDays: ["2026-12-25"],
      holidays: [{ name: "Christmas", date: "2026-12-25", placeholder: true }],
    })
    expect(afterCutoff!.shipped_dates.start).toBe("2026-12-08")
    expect(afterCutoff!.arrival_dates.end).toBe("2026-12-18")
  })

  it("returns null for routes without a transit entry and throws when min > max (A41, A42)", () => {
    const unsupported = computeDeliveryEstimate({
      shipFrom: "US",
      destinationCountry: "JP",
      productionDaysMin: 2,
      productionDaysMax: 4,
      now: new Date("2026-12-03T15:00:00Z"),
      shippingTable: SAMPLE_TABLE,
      nonWorkingDays: [],
      holidays: [],
    })
    expect(unsupported).toBeNull()

    expect(() =>
      computeDeliveryEstimate({
        shipFrom: "US",
        destinationCountry: "US",
        productionDaysMin: 5,
        productionDaysMax: 2,
        now: new Date("2026-12-03T15:00:00Z"),
        shippingTable: SAMPLE_TABLE,
        nonWorkingDays: [],
        holidays: [],
      })
    ).toThrow(/min .* cannot be greater than max/i)
  })
})
