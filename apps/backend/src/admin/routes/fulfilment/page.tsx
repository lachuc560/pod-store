import { defineRouteConfig } from "@medusajs/admin-sdk"
import { HandTruck } from "@medusajs/icons"
import { Alert, Button, Label, StatusBadge, Textarea, clx, toast, usePrompt } from "@medusajs/ui"
import { useState } from "react"
import { useSearchParams } from "react-router-dom"
import { FulfilOrderPanel } from "../../components/fulfil-order-panel"
import { EmptyNote, ErrorNote, LoadingRows, PageHeader, Pager, Panel, SearchBox, Segmented } from "../../components/kit"
import { adminApi, errorText, useAdminData, useDebounced } from "../../lib/api"
import { ago, fulfilmentStatus, moneyMinor } from "../../lib/format"

type QueueTab = "all" | "needs_attention" | "not_sent" | "new" | "in_production" | "shipped" | "cancelled" | "cancelled_active" | "stalled"

interface QueueOrder {
  order_id: string
  order_number: string
  customer_email: string | null
  status: string
  has_record: boolean
  manual_review: boolean
  currency: string
  revenue_minor: number
  margin_minor: number | null
  cost_is_estimate: boolean
  created_at: string
  suppliers: string[]
  not_sent: boolean
  order_cancelled: boolean
  refunded: boolean
}
interface QueueResponse {
  orders: QueueOrder[]
  counts: Record<QueueTab, number>
  total: number
  limit: number
  pause: { paused: boolean; envPaused: boolean; dbPaused: boolean; reason: string | null }
  suppliers: Array<{ code: string; name: string; mode: string }>
}

export const config = defineRouteConfig({ label: "Fulfillment", icon: HandTruck, rank: 2 })

const TABS: Array<{ value: QueueTab; label: string; empty: string }> = [
  { value: "all", label: "All", empty: "Paid orders appear here." },
  { value: "needs_attention", label: "Needs attention", empty: "Nothing is stuck." },
  { value: "not_sent", label: "Paid, not sent", empty: "Every paid order has gone to a supplier." },
  { value: "new", label: "New", empty: "No order is waiting to go out." },
  { value: "in_production", label: "In production", empty: "No order is being made right now." },
  { value: "shipped", label: "Shipped", empty: "No order has shipped yet." },
  { value: "cancelled", label: "Canceled", empty: "No order was canceled." },
  { value: "cancelled_active", label: "Canceled, still in production", empty: "No canceled order is still being made." },
  { value: "stalled", label: "Stalled at supplier", empty: "No order is stuck at a supplier." },
]

export default function FulfilmentQueuePage() {
  const [params, setParams] = useSearchParams()
  const tab = (TABS.find((t) => t.value === params.get("tab")) ?? TABS[0]).value
  const supplier = params.get("supplier") ?? ""
  const reviewOnly = params.get("review") === "1"
  const page = Math.max(1, Number(params.get("page")) || 1)
  const selected = params.get("order")
  const [search, setSearch] = useState("")
  const [importing, setImporting] = useState(false)
  const [pauseBusy, setPauseBusy] = useState(false)
  const q = useDebounced(search).trim()

  const query = new URLSearchParams({ tab, page: String(page) })
  if (supplier) query.set("supplier", supplier)
  if (reviewOnly) query.set("manual_review", "true")
  if (q) query.set("q", q)
  const { data, error, loading, reload } = useAdminData<QueueResponse>(`/admin/fulfil/orders?${query}`)

  const update = (values: Record<string, string | null>) =>
    setParams((p) => {
      for (const [k, v] of Object.entries(values)) v ? p.set(k, v) : p.delete(k)
      return p
    })
  const current = selected ?? data?.orders[0]?.order_id ?? null
  const currentRow = data?.orders.find((o) => o.order_id === current)

  async function setPaused(paused: boolean) {
    setPauseBusy(true)
    try {
      await adminApi("/admin/fulfil/settings/pause", {
        method: "POST",
        body: { paused, reason: paused ? "Paused from Fulfillment queue" : "Resumed from Fulfillment queue" },
      })
      toast.success(paused ? "Supplier submissions paused" : "Supplier submissions resumed")
      await reload()
    } catch (err) {
      toast.error("Nothing was changed", { description: errorText(err) })
    } finally {
      setPauseBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <PageHeader
        title="Fulfillment"
        actions={
          <>
            <Button size="small" variant="secondary" aria-expanded={importing} onClick={() => setImporting(!importing)}>
              Import tracking
            </Button>
            {data && !data.pause.envPaused && (
              <Button
                size="small"
                variant={data.pause.dbPaused ? "primary" : "secondary"}
                isLoading={pauseBusy}
                onClick={() => void setPaused(!data.pause.dbPaused)}
              >
                {data.pause.dbPaused ? "Resume submissions" : "Pause submissions"}
              </Button>
            )}
          </>
        }
      >
        Orders on their way through the print suppliers.
      </PageHeader>

      {data?.pause.paused && (
        <Alert variant="warning">
          Nothing is being sent to suppliers. New orders wait until submissions resume.
          {data.pause.envPaused && " They are paused in the server settings (FULFIL_SUBMISSIONS), so they cannot be resumed from here."}
        </Alert>
      )}
      {importing && <TrackingImport onImported={reload} />}

      <Segmented
        label="Order state"
        value={tab}
        options={TABS.filter((t) => !["cancelled_active", "stalled"].includes(t.value) || tab === t.value || (data?.counts[t.value] ?? 0) > 0).map((t) => ({
          value: t.value,
          label: t.label,
          count: data?.counts[t.value],
        }))}
        onChange={(v) => update({ tab: v === "all" ? null : v, page: null, order: null })}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <Segmented
            label="Supplier"
            value={supplier}
            options={[{ value: "", label: "Any supplier" }, ...(data?.suppliers ?? []).map((s) => ({ value: s.code, label: s.name }))]}
            onChange={(v) => update({ supplier: v, page: null, order: null })}
          />
          <Segmented
            label="Review"
            value={reviewOnly ? "1" : ""}
            options={[
              { value: "", label: "Any review state" },
              { value: "1", label: "Check by hand" },
            ]}
            onChange={(v) => update({ review: v, page: null, order: null })}
          />
        </div>
        <SearchBox
          label="Search order number or email"
          value={search}
          onChange={(v) => {
            setSearch(v)
            update({ page: null, order: null })
          }}
        />
      </div>

      {error && <ErrorNote message={error} onRetry={() => void reload()} />}
      <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-[320px_minmax(0,1fr)]">
        <Panel flush>
          {!data ? (
            error ? null : <LoadingRows />
          ) : data.orders.length === 0 ? (
            <EmptyNote title={q || supplier || reviewOnly ? "No orders match these filters" : "No orders here"}>
              {q || supplier || reviewOnly ? "Clear the search or pick another supplier." : TABS.find((t) => t.value === tab)?.empty}
            </EmptyNote>
          ) : (
            <ul className={clx(loading && "opacity-60")}>
              {data.orders.map((o) => {
                const status = o.has_record ? fulfilmentStatus(o.status) : { label: "Not started", color: "orange" as const }
                return (
                  <li key={o.order_id} className="border-b border-ui-border-base last:border-b-0">
                    <button
                      type="button"
                      aria-pressed={o.order_id === current}
                      onClick={() => update({ order: o.order_id })}
                      className={clx(
                        "txt-compact-small block w-full px-4 py-2 text-left outline-none transition-fg focus-visible:shadow-borders-focus",
                        o.order_id === current ? "bg-ui-bg-highlight" : "hover:bg-ui-bg-base-hover"
                      )}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-ui-fg-base">#{o.order_number}</span>
                        <StatusBadge className="shrink-0" color={status.color}>{status.label}</StatusBadge>
                      </span>
                      <span className="mt-0.5 block truncate text-ui-fg-subtle">{o.customer_email || "No email"}</span>
                      <span className="txt-compact-xsmall mt-0.5 flex justify-between gap-2 text-ui-fg-muted">
                        <span className="truncate">
                          {moneyMinor(o.revenue_minor, o.currency)}
                          {o.margin_minor !== null && `, margin ${moneyMinor(o.margin_minor, o.currency)}${o.cost_is_estimate ? " est." : ""}`}
                          {o.refunded ? ", refunded" : ""}
                          {o.suppliers.length > 0 && `, ${o.suppliers.join(" + ")}`}
                        </span>
                        <span className="shrink-0">{ago(o.created_at)}</span>
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
          {data && <Pager page={page} limit={data.limit} total={data.total} onPage={(n) => update({ page: String(n), order: null })} />}
        </Panel>
        {current && (
          <FulfilOrderPanel key={current} orderId={current} orderNumber={currentRow?.order_number} linkToOrder onMutated={() => void reload()} />
        )}
      </div>
    </div>
  )
}

interface ImportResult {
  imported: number
  shipped_emails_sent: number
  unmatched: Array<{ row: { reference?: string | null; order_number?: string | null; tracking_number?: string }; reason: string }>
}

function TrackingImport({ onImported }: { onImported: () => Promise<void> }) {
  const [csv, setCsv] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<ImportResult | null>(null)
  const prompt = usePrompt()
  const rows = csv.trim().split("\n").filter((l) => l.trim()).length - 1

  async function submit() {
    const ok = await prompt({
      title: `Import ${rows} tracking ${rows === 1 ? "number" : "numbers"}?`,
      description: "Matching orders are marked as shipped and each customer gets a shipping email. This cannot be undone.",
      confirmText: "Import and email customers",
      cancelText: "Not yet",
      variant: "confirmation",
    })
    if (!ok) return
    setBusy(true)
    setError(null)
    setResult(null)
    try {
      const res = await adminApi<ImportResult>("/admin/fulfil/manual/import-tracking", { method: "POST", body: { csv } })
      setResult(res)
      if (res.unmatched.length === 0) setCsv("")
      await onImported()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Panel title="Import tracking numbers">
      <div className="flex flex-col gap-2">
        <Label htmlFor="tracking-csv" size="small" className="text-ui-fg-subtle">
          For suppliers without a live connection. Paste CSV with this first row: reference,carrier,tracking_number,tracking_url
        </Label>
        <Textarea id="tracking-csv" rows={4} className="font-mono" value={csv} disabled={busy} onChange={(e) => setCsv(e.target.value)} />
        {error && <ErrorNote message={error} />}
        {result && (
          <Alert variant={result.unmatched.length ? "warning" : "success"}>
            {result.imported} imported, {result.shipped_emails_sent} shipping emails sent.
            {result.unmatched.length > 0 && (
              <>
                {" "}
                {result.unmatched.length} not imported:
                <ul className="mt-1 list-disc pl-4">
                  {result.unmatched.slice(0, 20).map((u, i) => (
                    <li key={i}>
                      {u.row.reference || u.row.order_number || u.row.tracking_number || "Empty row"}: {u.reason}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Alert>
        )}
        <div>
          <Button size="small" disabled={rows < 1 || busy} isLoading={busy} onClick={() => void submit()}>
            {rows > 0 ? `Import ${rows} ${rows === 1 ? "row" : "rows"}` : "Import"}
          </Button>
        </div>
      </div>
    </Panel>
  )
}
