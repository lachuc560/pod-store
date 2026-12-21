import { afterAll, describe, expect, it } from "vitest"
import { openTestDb } from "../../../lib/__tests__/pg-test-db"
import { csvCell, csvRow } from "../../../lib/csv"
import { loadAttention } from "../attention"
import { loadDashboard, parseDashboardParams, percentChange } from "../dashboard"
import { listSubscribers } from "../subscribers"

const { db, close } = openTestDb()
afterAll(close)

describe("dashboard parameters", () => {
  it("falls back on unknown periods, scopes, and time zones", () => {
    expect(parseDashboardParams({ days: "45", tz: "Not/AZone", orders: "x" })).toEqual({
      days: 30,
      timeZone: "UTC",
      scope: null,
    })
    expect(parseDashboardParams({ tz: "UTC'; drop table x" }).timeZone).toBe("UTC")
    expect(parseDashboardParams({ days: "7", tz: "America/New_York", orders: "live" })).toEqual({
      days: 7,
      timeZone: "America/New_York",
      scope: "live",
    })
  })

  it("has no percentage when there is nothing to compare with", () => {
    expect(percentChange(10, 0)).toBeNull()
    expect(percentChange(150, 100)).toBe(50)
    expect(percentChange(1, 3)).toBe(-66.7)
  })
})

describe("dashboard figures against the raw rows", () => {
  it("matches totals computed in JavaScript from captures, refunds, and orders", async () => {
    const dash = await loadDashboard(db, { days: 90, timeZone: "America/New_York", scope: "test" })
    const start = new Date(dash.period.start as string).getTime()
    const captures = (
      await db.raw(
        `select o."id", o."email", o."created_at", c."amount" from "capture" c
         join "payment" p on p."id" = c."payment_id" join "order_payment_collection" l on l."payment_collection_id" = p."payment_collection_id"
         join "order" o on o."id" = l."order_id" where p."provider_id" like 'pp_manual-test%' and c."deleted_at" is null and o."deleted_at" is null`
      )
    ).rows!.filter((r) => new Date(r.created_at as string).getTime() >= start)
    const revenue = captures.reduce((sum, r) => sum + Number(r.amount), 0)
    expect(dash.kpis.revenue.value).toBeCloseTo(revenue, 1)
    expect(dash.kpis.orders.value).toBe(new Set(captures.map((r) => r.id)).size)
    expect(dash.daily).toHaveLength(90)
    expect(dash.daily.reduce((s, d) => s + d.orders, 0)).toBe(dash.kpis.orders.value)
    expect(dash.daily.reduce((s, d) => s + d.revenue, 0)).toBeCloseTo(revenue, 0)
    expect(dash.customers.new_customers + dash.customers.returning_customers).toBe(
      new Set(captures.map((r) => String(r.email).toLowerCase())).size
    )
  })

  it("keeps test orders out of live figures", async () => {
    const live = await loadDashboard(db, { days: 90, timeZone: "UTC", scope: "live" })
    if (live.live_orders_total === 0) expect(live.kpis.revenue.value).toBe(0)
    expect(live.orders_shown).toBe("live")
  })

  it("returns every attention item with a place to fix it", async () => {
    const items = await loadAttention(db)
    expect(items.length).toBeGreaterThanOrEqual(12)
    for (const item of items) {
      expect(Number.isInteger(item.count)).toBe(true)
      expect(item.href).toMatch(/^\//)
    }
  })
})

describe("newsletter export", () => {
  it("neutralises spreadsheet formulas and quotes separators", () => {
    expect(csvCell("=HYPERLINK(\"x\")@example.com")).toBe(`"'=HYPERLINK(""x"")@example.com"`)
    for (const v of ["+1", "-1", "@SUM(A1)", "  =1+1", "\t=1", "＝1"]) {
      expect(csvCell(v).replace(/^"/, "").startsWith("'")).toBe(true)
    }
    expect(csvCell("person@example.com")).toBe("person@example.com")
    expect(csvCell(null)).toBe("")
    expect(csvRow(["a", "b,c"])).toBe('a,"b,c"\r\n')
  })

  it("works whether or not the unsubscribed_at column exists, and treats % as text", async () => {
    const all = await listSubscribers(db, { status: "all", search: "", limit: 5, offset: 0 })
    expect(all.counts.subscribed + all.counts.unsubscribed).toBe(all.counts.all)
    const none = await listSubscribers(db, { status: "all", search: "%", limit: 5, offset: 0 })
    expect(none.total).toBe(0)
  })
})
