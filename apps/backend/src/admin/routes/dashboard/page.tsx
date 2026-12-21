import { defineRouteConfig } from "@medusajs/admin-sdk"
import { ChartBar, ExclamationCircle, ArrowPath, CheckCircle } from "@medusajs/icons"
import { Alert, Button, Skeleton, Text, clx } from "@medusajs/ui"
import { useState, type ReactNode } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { ErrorNote, PageHeader, Panel, Segmented, linkClass } from "../../components/kit"
import { SalesChart, type DailyPoint } from "../../components/sales-chart"
import { useAdminData } from "../../lib/api"
import { count, money, shortDate } from "../../lib/format"

interface Metric {
  value: number
  previous: number
  change_pct: number | null
}
interface ProductRow {
  product_id: string | null
  title: string
  handle: string | null
  units: number
  orders: number
  revenue: number
}
interface AttentionItem {
  key: string
  label: string
  detail: string
  count: number
  href: string
  severity: "high" | "medium" | "low"
}
interface DashboardData {
  days: number
  time_zone: string
  currency: string
  orders_shown: "live" | "test"
  live_orders_total: number
  test_orders_total: number
  other_currency_orders: number
  period: { start: string; previous_start: string; previous_end: string }
  kpis: { revenue: Metric; orders: Metric; average_order: Metric; refunds: Metric & { count: number } }
  daily: DailyPoint[]
  funnel: Array<{ step: string; sessions: number; demo_sessions: number; from_previous_pct: number | null }>
  top_products: { by_revenue: ProductRow[]; by_units: ProductRow[] }
  discounts: Array<{ code: string; orders: number; discount: number; revenue: number }>
  customers: {
    new_customers: number
    returning_customers: number
    ordered_more_than_once: number
    new_revenue: number
    returning_revenue: number
  }
  attention: AttentionItem[]
  fulfilment_paused: boolean
  generated_at: string
}

export const config = defineRouteConfig({ label: "Dashboard", icon: ChartBar, rank: 1 })

const DAY_OPTIONS = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
] as const

const STEP_LABEL: Record<string, string> = {
  view_item: "Viewed a product",
  add_to_cart: "Added to cart",
  begin_checkout: "Started checkout",
  purchase: "Purchased",
}

export default function DashboardPage() {
  const [params, setParams] = useSearchParams()
  const days = DAY_OPTIONS.some((d) => d.value === params.get("days")) ? params.get("days")! : "30"
  const orders = params.get("orders")
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
  const query = new URLSearchParams({ days, tz })
  if (orders) query.set("orders", orders)
  const { data, error, loading, reload } = useAdminData<DashboardData>(`/admin/dashboard?${query}`)

  const set = (key: string, value: string) =>
    setParams((p) => {
      p.set(key, value)
      return p
    })

  return (
    <div className="flex flex-col gap-3">
      <PageHeader
        title="Dashboard"
        actions={
          <>
            <Segmented label="Period" value={days} options={[...DAY_OPTIONS]} onChange={(v) => set("days", v)} />
            <Button size="small" variant="secondary" isLoading={loading && Boolean(data)} onClick={() => void reload()}>
              <ArrowPath /> Refresh
            </Button>
          </>
        }
      >
        {data
          ? `${shortDate(data.period.start)} to today, compared with the ${data.days} days before, up to the same time of day. Days are in ${data.time_zone}.`
          : "Sales, shoppers, and what needs your attention."}
      </PageHeader>

      {error && <ErrorNote message={error} onRetry={() => void reload()} />}
      {!data && !error && <LoadingDashboard />}
      {data && (
        <>
          <DataNotice data={data} onSwitch={(v) => set("orders", v)} />
          <Kpis data={data} />
          <div className="grid grid-cols-1 items-start gap-3 xl:grid-cols-[minmax(0,1fr)_380px]">
            <div className="flex min-w-0 flex-col gap-3">
              <SalesChart points={data.daily} currency={data.currency} days={data.days} />
              <TopProducts data={data} />
              <Customers data={data} />
            </div>
            <div className="order-first grid min-w-0 grid-cols-1 items-start gap-3 md:grid-cols-2 xl:order-none xl:grid-cols-1">
              <Attention items={data.attention} paused={data.fulfilment_paused} />
              <div className="flex min-w-0 flex-col gap-3">
                <Funnel data={data} />
                <Discounts data={data} />
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  )
}

/** Says plainly whether the sales on screen are real, and lets the owner switch. */
function DataNotice({ data, onSwitch }: { data: DashboardData; onSwitch: (v: "live" | "test") => void }) {
  if (data.test_orders_total === 0 && data.other_currency_orders === 0) return null
  const test = data.orders_shown === "test"
  return (
    <Alert variant={test ? "warning" : "info"}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <span>
          {test
            ? `Sales below are ${count(data.test_orders_total)} test orders paid with the development payment method. No real money was taken. `
            : `Sales below are live orders only. ${count(data.test_orders_total)} test orders are left out. `}
          {data.live_orders_total === 0 && test && "This shop has no live orders yet. "}
          Needs attention counts both.
          {data.other_currency_orders > 0 &&
            ` ${count(data.other_currency_orders)} orders in other currencies are not included.`}
        </span>
        {data.test_orders_total > 0 && (
          <Segmented
            label="Orders to show"
            value={data.orders_shown}
            options={[
              { value: "live", label: "Live orders", count: data.live_orders_total },
              { value: "test", label: "Test orders", count: data.test_orders_total },
            ]}
            onChange={onSwitch}
          />
        )}
      </div>
    </Alert>
  )
}

function Change({ metric, lowerIsBetter }: { metric: Metric; lowerIsBetter?: boolean }) {
  if (metric.change_pct === null) {
    return <span className="text-ui-fg-muted">{metric.value === 0 ? "None before either" : "None in the period before"}</span>
  }
  const up = metric.change_pct > 0
  const good = metric.change_pct === 0 ? null : up !== Boolean(lowerIsBetter)
  return (
    <span className={clx(good === null ? "text-ui-fg-muted" : good ? "text-ui-tag-green-text" : "text-ui-tag-red-text")}>
      {metric.change_pct === 0
        ? "Same as before"
        : `${up ? "Up" : "Down"} ${Math.abs(metric.change_pct).toLocaleString("en-US")}%`}
    </span>
  )
}

function Kpis({ data }: { data: DashboardData }) {
  const { revenue, orders, average_order, refunds } = data.kpis
  const cur = data.currency
  const small: Array<{ label: string; metric: Metric; text: string; previous: string; lower?: boolean; extra?: string }> = [
    { label: "Orders", metric: orders, text: count(orders.value), previous: count(orders.previous) },
    {
      label: "Average order",
      metric: average_order,
      text: money(average_order.value, cur),
      previous: money(average_order.previous, cur),
    },
    {
      label: "Refunds",
      metric: refunds,
      text: money(refunds.value, cur),
      previous: money(refunds.previous, cur),
      lower: true,
      extra: `${count(refunds.count)} made`,
    },
  ]
  return (
    <Panel flush>
      <dl className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-[1.6fr_1fr_1fr_1fr]">
        <div className="border-b border-ui-border-base px-4 py-3 sm:col-span-3 lg:col-span-1 lg:border-b-0 lg:border-r">
          <dt className="txt-compact-small text-ui-fg-subtle">Revenue</dt>
          <dd className="mt-1 text-[36px] font-semibold leading-10 tracking-tight text-ui-fg-base">{money(revenue.value, cur)}</dd>
          <dd className="txt-compact-small mt-1 text-ui-fg-subtle">
            <Change metric={revenue} />
            {revenue.previous > 0 && ` from ${money(revenue.previous, cur)}`} · {money(revenue.value - refunds.value, cur)} after refunds
          </dd>
        </div>
        {small.map((s) => (
          <div key={s.label} className="px-4 py-3 sm:border-r sm:border-ui-border-base sm:last:border-r-0">
            <dt className="txt-compact-small text-ui-fg-subtle">{s.label}</dt>
            <dd className="mt-1 text-xl font-semibold leading-10 text-ui-fg-base">{s.text}</dd>
            <dd className="txt-compact-small mt-1 text-ui-fg-subtle">
              <Change metric={s.metric} lowerIsBetter={s.lower} />
              {s.metric.previous > 0 && ` from ${s.previous}`}
              {s.extra ? ` · ${s.extra}` : ""}
            </dd>
          </div>
        ))}
      </dl>
    </Panel>
  )
}

function Attention({ items, paused }: { items: AttentionItem[]; paused: boolean }) {
  const order = { high: 0, medium: 1, low: 2 }
  const open = items.filter((i) => i.count > 0).sort((a, b) => order[a.severity] - order[b.severity])
  const clear = items.filter((i) => i.count === 0)
  return (
    <Panel title="Needs attention" aside={open.length ? `${open.length} of ${items.length} checks` : undefined} flush>
      <ul>
        {paused && (
          <AttentionRow
            item={{
              key: "paused",
              label: "Supplier submissions are paused",
              detail: "New orders wait until you resume them.",
              count: 0,
              href: "/fulfilment",
              severity: "high",
            }}
            hideCount
          />
        )}
        {open.map((item) => (
          <AttentionRow key={item.key} item={item} />
        ))}
      </ul>
      {clear.length > 0 && (
        <div className="txt-compact-small flex items-start gap-2 px-4 py-2.5 text-ui-fg-muted">
          <CheckCircle className="mt-0.5 shrink-0" />
          <span>Nothing open: {clear.map((i) => i.label.toLowerCase()).join(", ")}.</span>
        </div>
      )}
    </Panel>
  )
}

function AttentionRow({ item, hideCount }: { item: AttentionItem; hideCount?: boolean }) {
  return (
    <li className="border-b border-ui-border-base">
      <Link
        to={item.href}
        className="flex items-start gap-2.5 px-4 py-2 outline-none transition-fg hover:bg-ui-bg-base-hover focus-visible:shadow-borders-focus"
      >
        <ExclamationCircle
          className={clx(
            "mt-0.5 shrink-0",
            item.severity === "high" ? "text-ui-tag-red-icon" : item.severity === "medium" ? "text-ui-tag-orange-icon" : "text-ui-fg-muted"
          )}
        />
        <span className="min-w-0 flex-1">
          <span className="txt-compact-small-plus block text-ui-fg-base">{item.label}</span>
          <span className="txt-compact-xsmall block text-ui-fg-subtle">{item.detail}</span>
        </span>
        {!hideCount && <span className="txt-compact-medium-plus tabular-nums text-ui-fg-base">{count(item.count)}</span>}
      </Link>
    </li>
  )
}

function Bar({ share }: { share: number }) {
  return (
    <span className="block h-1.5 w-full overflow-hidden rounded-full bg-ui-bg-component" aria-hidden>
      <span className="block h-full rounded-full bg-ui-fg-interactive" style={{ width: `${Math.max(0, Math.min(100, share * 100))}%` }} />
    </span>
  )
}

function Row({ children }: { children: ReactNode }) {
  return <li className="border-b border-ui-border-base px-4 py-2 last:border-b-0">{children}</li>
}

function TopProducts({ data }: { data: DashboardData }) {
  const [by, setBy] = useState<"revenue" | "units">("revenue")
  const rows = by === "revenue" ? data.top_products.by_revenue : data.top_products.by_units
  const max = Math.max(1, ...rows.map((r) => (by === "revenue" ? r.revenue : r.units)))
  return (
    <Panel
      title="Top products"
      flush
      aside={
        <Segmented
          label="Rank products by"
          value={by}
          options={[
            { value: "revenue", label: "By revenue" },
            { value: "units", label: "By units" },
          ]}
          onChange={setBy}
        />
      }
    >
      {rows.length === 0 ? (
        <NoData>No products sold in this period.</NoData>
      ) : (
        <div className="overflow-x-auto">
          <table className="txt-compact-small w-full text-left">
            <thead>
              <tr className="border-b border-ui-border-base text-ui-fg-subtle">
                <th className="px-4 py-2 font-medium">Product</th>
                <th className="hidden w-32 px-2 py-2 font-medium md:table-cell">
                  <span className="sr-only">Share of the top product</span>
                </th>
                <th className="px-2 py-2 text-right font-medium">Orders</th>
                <th className="px-2 py-2 text-right font-medium">Units</th>
                <th className="px-4 py-2 text-right font-medium">Revenue</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.product_id ?? r.title} className="border-b border-ui-border-base last:border-b-0">
                  <td className="max-w-0 px-4 py-1.5" style={{ width: "55%" }}>
                    <span className="block truncate text-ui-fg-base" title={r.handle ?? r.title}>
                      {r.product_id ? (
                        <Link className={linkClass} to={`/products/${r.product_id}`}>
                          {r.title}
                        </Link>
                      ) : (
                        r.title
                      )}
                    </span>
                    {r.handle && <span className="txt-compact-xsmall block truncate text-ui-fg-muted">{r.handle}</span>}
                  </td>
                  <td className="hidden px-2 py-1.5 align-middle md:table-cell">
                    <Bar share={(by === "revenue" ? r.revenue : r.units) / max} />
                  </td>
                  <td className="px-2 py-1.5 text-right tabular-nums text-ui-fg-subtle">{count(r.orders)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums text-ui-fg-subtle">{count(r.units)}</td>
                  <td className="px-4 py-1.5 text-right tabular-nums text-ui-fg-base">{money(r.revenue, data.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="txt-compact-xsmall border-t border-ui-border-base px-4 py-2 text-ui-fg-muted">
            After discounts, before shipping and tax.
          </p>
        </div>
      )}
    </Panel>
  )
}

function Funnel({ data }: { data: DashboardData }) {
  const max = Math.max(1, ...data.funnel.map((f) => f.sessions))
  const demo = data.funnel.reduce((sum, f) => sum + f.demo_sessions, 0)
  const empty = data.funnel.every((f) => f.sessions === 0 && f.demo_sessions === 0)
  return (
    <Panel title="Shopper funnel" aside="Sessions" flush>
      {empty ? (
        <NoData>No shopper activity recorded in this period.</NoData>
      ) : (
        <ol>
          {data.funnel.map((f) => (
            <Row key={f.step}>
              <div className="txt-compact-small flex items-baseline justify-between gap-2">
                <span className="text-ui-fg-base">{STEP_LABEL[f.step] ?? f.step}</span>
                <span className="tabular-nums text-ui-fg-subtle">
                  {f.from_previous_pct !== null && `${f.from_previous_pct}% of the step above · `}
                  <span className="text-ui-fg-base">{count(f.sessions)}</span>
                  {demo > 0 && <span className="text-ui-fg-muted"> + {count(f.demo_sessions)} demo</span>}
                </span>
              </div>
              <div className="mt-1.5">
                <Bar share={f.sessions / max} />
              </div>
            </Row>
          ))}
        </ol>
      )}
      <p className="txt-compact-xsmall border-t border-ui-border-base px-4 py-2 text-ui-fg-muted">
        Counts shoppers who accepted analytics, so real traffic is higher.
        {demo > 0 && " Demo sessions are sample rows and are not in the bars or percentages."}
      </p>
    </Panel>
  )
}

function Customers({ data }: { data: DashboardData }) {
  const c = data.customers
  const total = c.new_customers + c.returning_customers
  const rows = [
    { label: "New", people: c.new_customers, revenue: c.new_revenue },
    { label: "Returning", people: c.returning_customers, revenue: c.returning_revenue },
  ]
  return (
    <Panel title="Customers" aside={`${count(total)} bought`} flush>
      {total === 0 ? (
        <NoData>No customers bought in this period.</NoData>
      ) : (
        <ul>
          {rows.map((r) => (
            <Row key={r.label}>
              <div className="txt-compact-small flex items-baseline justify-between gap-2">
                <span className="text-ui-fg-base">{r.label}</span>
                <span className="tabular-nums text-ui-fg-subtle">
                  {Math.round((r.people / total) * 100)}% · {money(r.revenue, data.currency)} ·{" "}
                  <span className="text-ui-fg-base">{count(r.people)}</span>
                </span>
              </div>
              <div className="mt-1.5">
                <Bar share={r.people / total} />
              </div>
            </Row>
          ))}
          <Row>
            <div className="txt-compact-small flex justify-between gap-2">
              <span className="text-ui-fg-base">Ordered more than once this period</span>
              <span className="tabular-nums text-ui-fg-base">{count(c.ordered_more_than_once)}</span>
            </div>
          </Row>
        </ul>
      )}
      <p className="txt-compact-xsmall border-t border-ui-border-base px-4 py-2 text-ui-fg-muted">
        New means the first paid order from that email address was in this period.
      </p>
    </Panel>
  )
}

function Discounts({ data }: { data: DashboardData }) {
  return (
    <Panel
      title="Discount codes used"
      aside={
        <Link className={linkClass} to="/promotions">
          Promotions
        </Link>
      }
      flush
    >
      {data.discounts.length === 0 ? (
        <NoData>No discount codes were used in this period.</NoData>
      ) : (
        <table className="txt-compact-small w-full text-left">
          <thead>
            <tr className="border-b border-ui-border-base text-ui-fg-subtle">
              <th className="px-4 py-2 font-medium">Code</th>
              <th className="px-2 py-2 text-right font-medium">Orders</th>
              <th className="px-2 py-2 text-right font-medium">Given away</th>
              <th className="px-4 py-2 text-right font-medium">Order value</th>
            </tr>
          </thead>
          <tbody>
            {data.discounts.map((d) => (
              <tr key={d.code} className="border-b border-ui-border-base last:border-b-0">
                <td className="max-w-40 truncate px-4 py-2 text-ui-fg-base" title={d.code}>
                  {d.code}
                </td>
                <td className="px-2 py-2 text-right tabular-nums text-ui-fg-subtle">{count(d.orders)}</td>
                <td className="px-2 py-2 text-right tabular-nums text-ui-fg-subtle">{money(d.discount, data.currency)}</td>
                <td className="px-4 py-2 text-right tabular-nums text-ui-fg-base">{money(d.revenue, data.currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  )
}

function NoData({ children }: { children: ReactNode }) {
  return (
    <Text size="small" className="px-4 py-4 text-ui-fg-subtle">
      {children}
    </Text>
  )
}

function LoadingDashboard() {
  return (
    <div className="flex flex-col gap-3" role="status" aria-label="Loading dashboard">
      <Skeleton className="h-28 w-full rounded-lg" />
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1fr)_380px]">
        <Skeleton className="h-72 rounded-lg" />
        <Skeleton className="h-72 rounded-lg" />
      </div>
    </div>
  )
}
