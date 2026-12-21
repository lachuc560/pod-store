/**
 * Read model for the admin dashboard. Every figure is aggregated in Postgres.
 *
 * Definitions (also shown on the page):
 * - Period: the last N calendar days in the viewer's time zone, today included.
 * - Previous period: the N days before that, up to the same time of day, so a half-finished
 *   today is compared with an equally long stretch.
 * - Revenue: money captured on orders placed in the period, before refunds.
 * - Orders: orders placed in the period with a captured payment.
 * - Refunds: successful refunds made in the period, whenever the order was placed.
 * - Test orders are the ones paid through the development `manual-test` provider.
 */
export interface DashboardSql {
  raw: (sql: string, params?: unknown[]) => Promise<{ rows?: Array<Record<string, unknown>> }>
}

export const DASHBOARD_DAYS = [7, 30, 90] as const
export type DashboardDays = (typeof DASHBOARD_DAYS)[number]
export type OrderScope = "live" | "test"

export const FUNNEL_STEPS = ["view_item", "add_to_cart", "begin_checkout", "purchase"] as const

export interface DashboardParams {
  days: DashboardDays
  timeZone: string
  scope: OrderScope
}

export function parseDashboardParams(query: Record<string, unknown> | undefined): {
  days: DashboardDays
  timeZone: string
  scope: OrderScope | null
} {
  const rawDays = Number(query?.days ?? 30)
  const days = (DASHBOARD_DAYS as readonly number[]).includes(rawDays)
    ? (rawDays as DashboardDays)
    : 30
  const scope = query?.orders === "live" || query?.orders === "test" ? query.orders : null
  let timeZone = "UTC"
  if (typeof query?.tz === "string" && /^[A-Za-z0-9_+\-/]{1,64}$/.test(query.tz)) {
    try {
      // Resolves aliases and rejects names Postgres would fail on.
      timeZone = new Intl.DateTimeFormat("en-US", { timeZone: query.tz }).resolvedOptions().timeZone
    } catch {
      timeZone = "UTC"
    }
  }
  return { days, timeZone, scope }
}

/** Change against the previous period. Null when there is nothing to compare with. */
export function percentChange(current: number, previous: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous === 0) return null
  return Math.round(((current - previous) / previous) * 1000) / 10
}

async function rows<T>(db: DashboardSql, sql: string, params: unknown[] = []): Promise<T[]> {
  const res = await db.raw(sql, params)
  return (res.rows || []) as T[]
}

const num = (v: unknown): number => {
  const n = Number(v ?? 0)
  return Number.isFinite(n) ? n : 0
}
const money = (v: unknown): number => Math.round(num(v) * 100) / 100

/** Start of the current period and of the previous one, as instants. Binds: tz, days, tz, tz, days, tz. */
const BOUNDS = `bounds as (
  select
    (date_trunc('day', now() at time zone ?) - (? - 1) * interval '1 day') at time zone ? as cur_start,
    (date_trunc('day', now() at time zone ?) - (2 * ? - 1) * interval '1 day') at time zone ? as prev_start
)`
const boundsParams = (p: { days: number; timeZone: string }) => [
  p.timeZone,
  p.days,
  p.timeZone,
  p.timeZone,
  p.days,
  p.timeZone,
]

/** Orders with a captured payment. Binds: one boolean, true for test orders. */
const PAID_ORDERS = `paid as (
  select o."id", o."created_at", lower(coalesce(o."email", '')) as email, m.captured
  from "order" o
  join lateral (
    select sum(c."amount") as captured, bool_or(p."provider_id" like 'pp_manual-test%') as is_test
    from "order_payment_collection" l
    join "payment" p on p."payment_collection_id" = l."payment_collection_id" and p."deleted_at" is null
    join "capture" c on c."payment_id" = p."id" and c."deleted_at" is null
    where l."order_id" = o."id" and l."deleted_at" is null
  ) m on m.captured > 0
  where o."deleted_at" is null and not o."is_draft_order" and m.is_test = ?
    and o."currency_code" = (select code from shop_currency)
)`

const SHOP_CURRENCY = `shop_currency as (
  select coalesce(
    (select "currency_code" from "store_currency" where "is_default" and "deleted_at" is null limit 1),
    'usd'
  ) as code
)`

export async function resolveOrderScope(
  db: DashboardSql,
  requested: OrderScope | null
): Promise<{ scope: OrderScope; liveOrders: number; testOrders: number; currency: string; otherCurrencyOrders: number }> {
  const [row] = await rows<Record<string, unknown>>(
    db,
    `with ${SHOP_CURRENCY}
     select
       count(distinct o."id") filter (where p."provider_id" not like 'pp_manual-test%') as live,
       count(distinct o."id") filter (where p."provider_id" like 'pp_manual-test%') as test,
       count(distinct o."id") filter (where o."currency_code" <> (select code from shop_currency)) as other_currency,
       (select code from shop_currency) as currency
     from "order" o
     join "order_payment_collection" l on l."order_id" = o."id" and l."deleted_at" is null
     join "payment" p on p."payment_collection_id" = l."payment_collection_id" and p."deleted_at" is null
     where o."deleted_at" is null and not o."is_draft_order"`
  )
  const liveOrders = num(row?.live)
  const testOrders = num(row?.test)
  return {
    scope: requested ?? (liveOrders === 0 && testOrders > 0 ? "test" : "live"),
    liveOrders,
    testOrders,
    currency: String(row?.currency || "usd").toUpperCase(),
    otherCurrencyOrders: num(row?.other_currency),
  }
}

export async function loadSales(db: DashboardSql, p: DashboardParams) {
  const isTest = p.scope === "test"
  const [totals, daily] = await Promise.all([
    rows<Record<string, unknown>>(
      db,
      `with ${BOUNDS}, ${SHOP_CURRENCY}, ${PAID_ORDERS},
       win as (
         select cur_start, prev_start, prev_start + (now() - cur_start) as prev_end from bounds
       ),
       refunds as (
         select r."amount", r."created_at"
         from "refund" r
         join "payment" p on p."id" = r."payment_id"
         where r."deleted_at" is null and r."status" = 'succeeded'
           and (p."provider_id" like 'pp_manual-test%') = ?
           and p."currency_code" = (select code from shop_currency)
       )
       select
         (select coalesce(sum(captured), 0) from paid, win where created_at >= cur_start) as revenue,
         (select count(*) from paid, win where created_at >= cur_start) as orders,
         (select coalesce(sum(captured), 0) from paid, win where created_at >= prev_start and created_at < prev_end) as prev_revenue,
         (select count(*) from paid, win where created_at >= prev_start and created_at < prev_end) as prev_orders,
         (select coalesce(sum("amount"), 0) from refunds, win where "created_at" >= cur_start) as refunds,
         (select count(*) from refunds, win where "created_at" >= cur_start) as refund_count,
         (select coalesce(sum("amount"), 0) from refunds, win where "created_at" >= prev_start and "created_at" < prev_end) as prev_refunds,
         (select cur_start from win) as cur_start, (select prev_start from win) as prev_start,
         (select prev_end from win) as prev_end`,
      [...boundsParams(p), isTest, isTest]
    ),
    rows<Record<string, unknown>>(
      db,
      `with ${BOUNDS}, ${SHOP_CURRENCY}, ${PAID_ORDERS},
       days as (
         select d::date as day
         from generate_series(
           date_trunc('day', now() at time zone ?) - (2 * ? - 1) * interval '1 day',
           date_trunc('day', now() at time zone ?), interval '1 day') d
       ),
       sales as (
         select (created_at at time zone ?)::date as day, sum(captured) as revenue, count(*) as orders
         from paid, bounds where created_at >= prev_start group by 1
       ),
       refunds as (
         select (r."created_at" at time zone ?)::date as day, sum(r."amount") as refunds
         from "refund" r join "payment" p on p."id" = r."payment_id", bounds
         where r."deleted_at" is null and r."status" = 'succeeded' and r."created_at" >= prev_start
           and (p."provider_id" like 'pp_manual-test%') = ?
           and p."currency_code" = (select code from shop_currency)
         group by 1
       )
       select to_char(days.day, 'YYYY-MM-DD') as day, coalesce(sales.revenue, 0) as revenue,
              coalesce(sales.orders, 0) as orders, coalesce(refunds.refunds, 0) as refunds
       from days left join sales using (day) left join refunds using (day)
       order by days.day`,
      [
        ...boundsParams(p),
        isTest,
        p.timeZone,
        p.days,
        p.timeZone,
        p.timeZone,
        p.timeZone,
        isTest,
      ]
    ),
  ])

  const t = totals[0] || {}
  const metric = (current: number, previous: number) => ({
    value: current,
    previous,
    change_pct: percentChange(current, previous),
  })
  const revenue = money(t.revenue)
  const prevRevenue = money(t.prev_revenue)
  const orders = num(t.orders)
  const prevOrders = num(t.prev_orders)
  const series = daily.map((d) => ({
    day: String(d.day),
    revenue: money(d.revenue),
    orders: num(d.orders),
    refunds: money(d.refunds),
  }))
  return {
    period: { start: t.cur_start, previous_start: t.prev_start, previous_end: t.prev_end },
    kpis: {
      revenue: metric(revenue, prevRevenue),
      orders: metric(orders, prevOrders),
      average_order: metric(
        orders ? money(revenue / orders) : 0,
        prevOrders ? money(prevRevenue / prevOrders) : 0
      ),
      refunds: { ...metric(money(t.refunds), money(t.prev_refunds)), count: num(t.refund_count) },
    },
    daily: series.slice(p.days).map((d, i) => ({ ...d, previous_revenue: series[i]?.revenue ?? 0 })),
  }
}

export async function loadFunnel(db: DashboardSql, p: DashboardParams) {
  const data = await rows<{ event_name: string; real: string; demo: string }>(
    db,
    `with ${BOUNDS}
     select "event_name",
            count(distinct "session_hash") filter (where not "is_demo") as real,
            count(distinct "session_hash") filter (where "is_demo") as demo
     from "pod_storefront_event", bounds
     where "deleted_at" is null and not "is_bot" and "occurred_at" >= cur_start
       and "event_name" in ('view_item', 'add_to_cart', 'begin_checkout', 'purchase')
     group by 1`,
    boundsParams(p)
  )
  const byName = new Map(data.map((r) => [r.event_name, r]))
  let previous: number | null = null
  return FUNNEL_STEPS.map((step) => {
    const sessions = num(byName.get(step)?.real)
    const row = {
      step,
      sessions,
      demo_sessions: num(byName.get(step)?.demo),
      from_previous_pct:
        previous !== null && previous > 0 ? Math.round((sessions / previous) * 1000) / 10 : null,
    }
    previous = sessions
    return row
  })
}

export async function loadTopProducts(db: DashboardSql, p: DashboardParams, limit = 8) {
  const data = await rows<Record<string, unknown>>(
    db,
    `with ${BOUNDS}, ${SHOP_CURRENCY}, ${PAID_ORDERS},
     agg as (
       select coalesce(li."product_id", li."title") as key, max(li."product_id") as product_id,
              max(coalesce(li."product_title", li."title")) as title, max(li."product_handle") as handle,
              sum(oi."quantity") as units, count(distinct paid.id) as orders,
              sum(oi."quantity" * coalesce(oi."unit_price", li."unit_price") - coalesce(adj.amount, 0)) as revenue
       from paid
       join bounds on paid.created_at >= bounds.cur_start
       join "order_item" oi on oi."order_id" = paid.id and oi."version" = (
         select max(x."version") from "order_item" x where x."order_id" = paid.id and x."deleted_at" is null) and oi."deleted_at" is null
       join "order_line_item" li on li."id" = oi."item_id" and li."deleted_at" is null
       left join lateral (
         select sum(a."amount") as amount from "order_line_item_adjustment" a
         where a."item_id" = li."id" and a."deleted_at" is null
           and a."version" = (select max(x."version") from "order_line_item_adjustment" x
                              where x."item_id" = li."id" and x."deleted_at" is null)
       ) adj on true
       group by 1
     ),
     ranked as (
       select *, row_number() over (order by revenue desc, title) as revenue_rank,
                 row_number() over (order by units desc, revenue desc, title) as units_rank
       from agg
     )
     select * from ranked where revenue_rank <= ? or units_rank <= ?`,
    [...boundsParams(p), p.scope === "test", limit, limit]
  )
  const items = data.map((r) => ({
    product_id: r.product_id ? String(r.product_id) : null,
    title: String(r.title || "Untitled"),
    handle: r.handle ? String(r.handle) : null,
    units: num(r.units),
    orders: num(r.orders),
    revenue: money(r.revenue),
    revenueRank: num(r.revenue_rank),
    unitsRank: num(r.units_rank),
  }))
  const strip = ({ revenueRank: _r, unitsRank: _u, ...rest }: (typeof items)[number]) => rest
  return {
    by_revenue: items.filter((i) => i.revenueRank <= limit).sort((a, b) => a.revenueRank - b.revenueRank).map(strip),
    by_units: items.filter((i) => i.unitsRank <= limit).sort((a, b) => a.unitsRank - b.unitsRank).map(strip),
  }
}

export async function loadDiscounts(db: DashboardSql, p: DashboardParams, limit = 8) {
  const data = await rows<Record<string, unknown>>(
    db,
    `with ${BOUNDS}, ${SHOP_CURRENCY}, ${PAID_ORDERS},
     used as (
       select paid.id, paid.captured, a."code", a."amount"
       from paid join bounds on paid.created_at >= bounds.cur_start
       join "order_item" oi on oi."order_id" = paid.id and oi."version" = (
         select max(x."version") from "order_item" x where x."order_id" = paid.id and x."deleted_at" is null) and oi."deleted_at" is null
       join "order_line_item_adjustment" a on a."item_id" = oi."item_id" and a."deleted_at" is null
         and a."version" = (select max(x."version") from "order_line_item_adjustment" x
                            where x."item_id" = oi."item_id" and x."deleted_at" is null)
       where a."code" is not null
       union all
       select paid.id, paid.captured, a."code", a."amount"
       from paid join bounds on paid.created_at >= bounds.cur_start
       join "order_shipping" os on os."order_id" = paid.id and os."deleted_at" is null
         and os."version" = (select max(x."version") from "order_shipping" x where x."order_id" = paid.id and x."deleted_at" is null)
       join "order_shipping_method_adjustment" a on a."shipping_method_id" = os."shipping_method_id" and a."deleted_at" is null
         and a."version" = (select max(x."version") from "order_shipping_method_adjustment" x
                            where x."shipping_method_id" = os."shipping_method_id" and x."deleted_at" is null)
       where a."code" is not null
     ),
     per_order as (
       select "code", id, max(captured) as captured, sum("amount") as amount from used group by 1, 2
     )
     select "code", count(*) as orders, sum(amount) as discount, sum(captured) as revenue
     from per_order group by 1 order by count(*) desc, sum(amount) desc, "code" limit ?`,
    [...boundsParams(p), p.scope === "test", limit]
  )
  return data.map((r) => ({
    code: String(r.code),
    orders: num(r.orders),
    discount: money(r.discount),
    revenue: money(r.revenue),
  }))
}

export async function loadCustomers(db: DashboardSql, p: DashboardParams) {
  const [row] = await rows<Record<string, unknown>>(
    db,
    `with ${BOUNDS}, ${SHOP_CURRENCY}, ${PAID_ORDERS},
     people as (
       select email, min(created_at) as first_order,
              count(*) filter (where created_at >= cur_start) as orders,
              coalesce(sum(captured) filter (where created_at >= cur_start), 0) as revenue
       from paid, bounds where email <> '' group by email
     )
     select
       count(*) filter (where orders > 0 and first_order >= cur_start) as new_customers,
       count(*) filter (where orders > 0 and first_order < cur_start) as returning_customers,
       count(*) filter (where orders > 1) as ordered_more_than_once,
       coalesce(sum(revenue) filter (where first_order >= cur_start), 0) as new_revenue,
       coalesce(sum(revenue) filter (where first_order < cur_start), 0) as returning_revenue
     from people, bounds`,
    [...boundsParams(p), p.scope === "test"]
  )
  return {
    new_customers: num(row?.new_customers),
    returning_customers: num(row?.returning_customers),
    ordered_more_than_once: num(row?.ordered_more_than_once),
    new_revenue: money(row?.new_revenue),
    returning_revenue: money(row?.returning_revenue),
  }
}

export async function loadDashboard(
  db: DashboardSql,
  input: { days: DashboardDays; timeZone: string; scope: OrderScope | null }
) {
  const orderScope = await resolveOrderScope(db, input.scope)
  const p: DashboardParams = { days: input.days, timeZone: input.timeZone, scope: orderScope.scope }
  const [sales, funnel, products, discounts, customers] = await Promise.all([
    loadSales(db, p),
    loadFunnel(db, p),
    loadTopProducts(db, p),
    loadDiscounts(db, p),
    loadCustomers(db, p),
  ])
  return {
    days: p.days,
    time_zone: p.timeZone,
    currency: orderScope.currency,
    orders_shown: orderScope.scope,
    live_orders_total: orderScope.liveOrders,
    test_orders_total: orderScope.testOrders,
    other_currency_orders: orderScope.otherCurrencyOrders,
    ...sales,
    funnel,
    top_products: products,
    discounts,
    customers,
  }
}
