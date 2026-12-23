import { Alert, Button, StatusBadge, Text, clx, toast, usePrompt } from "@medusajs/ui"
import { useState, type ReactNode } from "react"
import { Link } from "react-router-dom"
import { adminApi, errorText, useAdminData } from "../lib/api"
import {
  allRequestsShipped,
  approvalWording,
  attentionReason,
  count,
  dateTime,
  fulfilmentStatus,
  money,
  moneyMinor,
} from "../lib/format"
import { CancelOrderDialog, hasMoneyAction, type CommerceInfo } from "./cancel-order-dialog"
import { Cell, DataTable, ErrorNote, LoadingRows, Panel, Segmented, linkClass } from "./kit"

interface LineDetail {
  id: string
  order_line_item_id: string
  product_title: string
  variant_title: string | null
  template_handle: string | null
  variant_key: string | null
  quantity: number
  unit_price_minor: number
  line_revenue_minor: number
  snapshot_id: string | null
  supplier_code: string | null
  supplier_sku: string | null
  ship_from_country: string | null
  cost_minor: number | null
  cost_currency: string | null
  cost_is_placeholder: boolean
  routing_rule_matched: string | null
  routing_reason: string | null
  print_file_download_url: string | null
  print_file_expires_at: string | null
  print_width_px: number | null
  print_height_px: number | null
  manual_review: boolean
  manual_review_reasons: string[]
  request_id: string | null
  preview_svg: string | null
  answers: Array<{ label: string; value: string }>
  eligible_suppliers: string[]
}

interface RequestDetail {
  id: string
  supplier_code: string
  supplier_name: string
  adapter_key: string
  effective_adapter_key: string
  mode?: string
  generation?: number
  ship_from_country: string
  status: string
  submission_label?: "not sent" | "sent to supplier" | "sent (dry run)" | "exported by hand"
  supplier_reference: string | null
  is_dry_run: boolean
  payload_json: Record<string, unknown> | null
  payload_log_path: string | null
  has_manual_export: boolean
  manual_export_url: string | null
  exported_at?: string | null
  upload_confirmed_by?: string | null
  upload_confirmed_at?: string | null
  review_approved_by?: string | null
  review_approved_at?: string | null
  links_reissued_at?: string | null
  tracking_carrier: string | null
  tracking_number: string | null
  tracking_url: string | null
  shipped_at: string | null
  delivered_at: string | null
  shipped_email_sent_at: string | null
  error_message: string | null
  attempt_count: number
  submitted_at: string | null
}

interface AuditEntry {
  id: string
  request_id: string | null
  action: string
  actor: string
  from_state: string | null
  to_state: string | null
  reason: string | null
  supplier_reference: string | null
  generation: number | null
  affected_lines: string[]
  created_at: string | null
}

interface OrderDetail {
  id: string
  order_id: string
  order_number: string
  customer_email: string | null
  destination_country: string | null
  status: string
  attention_reason: string | null
  manual_review: boolean
  manual_review_reasons: string[]
  review_approved_by?: string | null
  review_approved_at?: string | null
  scheduled_submit_after?: string | null
  currency: string
  financials: {
    revenue_minor: number
    cost_minor: number
    cost_currency?: string | null
    margin_minor: number | null
    margin_pct: number | null
    margin_unavailable_reason?: string | null
    is_estimate: boolean
  }
  cancelled_at: string | null
  cancel_reason: string | null
  last_synced_at: string | null
  lines: LineDetail[]
  requests: RequestDetail[]
  audit_history?: AuditEntry[]
}

interface DetailResponse {
  order: OrderDetail | null
  commerce: CommerceInfo | null
}

/** Supplier states where work may still be going on. */
const ACTIVE_REQUEST = new Set(["submitting", "submit_unknown", "submitted", "exported", "in_production"])
const SHIPPED = new Set(["partially_shipped", "shipped", "partially_delivered", "delivered"])

export function FulfilOrderPanel({
  orderId,
  orderNumber,
  linkToOrder = false,
  onMutated,
  onCancelled,
}: {
  orderId: string
  orderNumber?: string
  linkToOrder?: boolean
  onMutated?: () => void
  onCancelled?: () => void
}) {
  const { data, error, loading, reload } = useAdminData<DetailResponse>(`/admin/fulfil/orders/${encodeURIComponent(orderId)}`)
  const [busy, setBusy] = useState<string | null>(null)
  const [cancelOpen, setCancelOpen] = useState(false)
  const prompt = usePrompt()

  /** Runs one action, reports the result, and always reloads what is on screen. */
  async function run<T>(name: string, path: string, body: unknown, done: (res: T) => { ok: boolean; title: string; description?: string }) {
    setBusy(name)
    try {
      const res = done(await adminApi<T>(path, { method: "POST", body }))
      ;(res.ok ? toast.success : toast.warning)(res.title, { description: res.description })
    } catch (err) {
      toast.error("That did not work", { description: errorText(err) })
    } finally {
      await reload()
      onMutated?.()
      setBusy(null)
    }
  }

  if (!data) {
    return error ? (
      <ErrorNote message={error} onRetry={() => void reload()} />
    ) : (
      <Panel title="Fulfillment" flush>
        <LoadingRows rows={5} />
      </Panel>
    )
  }

  const { order, commerce } = data
  const base = `/admin/fulfil/orders/${encodeURIComponent(orderId)}`
  const number = order?.order_number && order.order_number !== orderId ? order.order_number : (orderNumber ?? orderId)
  const productionCancelled = order?.status === "cancelled"
  const shipped = Boolean(order && (SHIPPED.has(order.status) || allRequestsShipped(order.requests)))
  const approval = approvalWording(order?.requests ?? [])
  const activeRequests = order?.requests.some((r) => ACTIVE_REQUEST.has(r.status)) ?? false
  const moneyLeft = hasMoneyAction(commerce)
  const canCancel = !shipped && (productionCancelled ? moneyLeft : moneyLeft || activeRequests || !commerce?.order_cancelled)
  const needsApproval = Boolean(order && (order.status === "held_for_review" || (order.manual_review && !order.review_approved_at)) && !productionCancelled)
  const status = order ? fulfilmentStatus(order.status) : { label: "Not started", color: "grey" as const }

  const retry = () =>
    run<{ result: { status: string; attentionReason: string | null } }>("retry", `${base}/retry`, {}, ({ result }) => {
      const now = fulfilmentStatus(result.status)
      return now.color === "red"
        ? { ok: false, title: `Still: ${now.label.toLowerCase()}`, description: attentionReason(result.attentionReason) ?? undefined }
        : { ok: true, title: `Fulfillment is now: ${now.label.toLowerCase()}` }
    })

  return (
    <Panel
      title={linkToOrder ? `Order #${number}` : "Fulfillment"}
      aside={
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge color={status.color}>{status.label}</StatusBadge>
          {needsApproval && (
            <Button
              size="small"
              isLoading={busy === "approve"}
              disabled={busy !== null}
              onClick={() =>
                void run("approve", `${base}/approve-review`, { reason: "Approved in admin order view" }, () => ({
                  ok: true,
                  title: approval.title,
                  description: approval.description,
                }))
              }
            >
              {approval.button}
            </Button>
          )}
          {!productionCancelled && !shipped && !commerce?.order_cancelled && (order || (commerce?.captured ?? 0) > 0) && (
            <Button size="small" variant="secondary" isLoading={busy === "retry"} disabled={busy !== null} onClick={() => void retry()}>
              {order ? "Retry" : "Send to production"}
            </Button>
          )}
          {canCancel && (
            <Button
              size="small"
              variant="secondary"
              className="text-ui-fg-error"
              disabled={busy !== null}
              onClick={() => setCancelOpen(true)}
            >
              {productionCancelled ? "Refund customer" : commerce?.order_cancelled && !moneyLeft ? "Stop production" : "Cancel order"}
            </Button>
          )}
        </div>
      }
      className={clx(loading && "opacity-80")}
    >
      <div className="flex flex-col gap-4">
        {error && <ErrorNote message={error} onRetry={() => void reload()} />}
        <Facts order={order} commerce={commerce} orderId={orderId} linkToOrder={linkToOrder} />

        {commerce?.order_cancelled && activeRequests && (
          <Alert variant="error">
            This order is canceled, but the supplier may still be making it. Press Stop production.
          </Alert>
        )}
        {commerce?.order_cancelled && commerce.refund_due > 0 && (
          <Alert variant="error">
            This order is canceled, but {money(commerce.refund_due, commerce.currency)} was never refunded.
          </Alert>
        )}
        {productionCancelled && !commerce?.order_cancelled && moneyLeft && (
          <Alert variant="warning">Production is canceled and the payment was kept. The order is still open.</Alert>
        )}
        {shipped && (
          <Text size="small" className="text-ui-fg-subtle">
            This order has shipped, so it cannot be canceled. To give money back, use Refund in the Payments section of the order.
          </Text>
        )}
        {!order && (
          <Text size="small" className="text-ui-fg-subtle">
            {(commerce?.captured ?? 0) > 0
              ? "This order is paid but was never handed to fulfilment. Press Send to production."
              : "Fulfillment starts when the payment is captured. Capture it in the Payments section of the order."}
          </Text>
        )}
        {order?.attention_reason && !productionCancelled && (
          <Alert variant="error">
            <span className="break-words">{attentionReason(order.attention_reason)}</span>
          </Alert>
        )}
        {order && needsApproval && order.manual_review_reasons.length > 0 && (
          <Alert variant="warning">
            Check before approving: {order.manual_review_reasons.join("; ")}
          </Alert>
        )}

        {order && (
          <>
            <Section title={`Lines (${order.lines.length})`}>
              {order.lines.length === 0 ? (
                <Text size="small" className="text-ui-fg-subtle">
                  No lines recorded yet.
                </Text>
              ) : (
                order.lines.map((line) => (
                  <LineCard
                    key={line.id}
                    line={line}
                    currency={order.currency}
                    canReroute={!productionCancelled && !shipped}
                    busy={busy}
                    onReroute={(code) =>
                      run(`reroute:${line.id}`, `${base}/reroute`, {
                        target_supplier_code: code,
                        line_item_ids: [line.order_line_item_id],
                        reason: "Admin operator re-route",
                      }, () => ({ ok: true, title: `Line moved to ${code}` }))
                    }
                  />
                ))
              )}
            </Section>
            <Section title={`Supplier requests (${order.requests.length})`}>
              {order.requests.length === 0 ? (
                <Text size="small" className="text-ui-fg-subtle">
                  Nothing has been sent to a supplier.
                </Text>
              ) : (
                order.requests.map((r) => (
                  <RequestCard
                    key={r.id}
                    request={r}
                    busy={busy}
                    onConfirmUpload={async () => {
                      const ok = await prompt({
                        title: "Did you upload this order to the supplier?",
                        description: "The order moves to In production. Only confirm after the supplier accepted the file.",
                        confirmText: "Yes, it is uploaded",
                        cancelText: "Not yet",
                        variant: "confirmation",
                      })
                      if (ok)
                        await run(`confirm:${r.id}`, `/admin/fulfil/requests/${encodeURIComponent(r.id)}/confirm-upload`, {}, () => ({
                          ok: true,
                          title: "Moved to In production",
                        }))
                    }}
                    onReissue={() =>
                      run(`links:${r.id}`, `/admin/fulfil/requests/${encodeURIComponent(r.id)}/reissue-links`, {}, () => ({
                        ok: true,
                        title: "New print file links created",
                        description: "They work for 7 days.",
                      }))
                    }
                  />
                ))
              )}
            </Section>
            <History entries={order.audit_history ?? []} />
          </>
        )}
      </div>
      <CancelOrderDialog
        orderId={orderId}
        orderNumber={number}
        customerEmail={order?.customer_email ?? null}
        commerce={commerce}
        productionCancelled={productionCancelled}
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        onDone={async (cancelled) => {
          await reload()
          onMutated?.()
          if (cancelled) onCancelled?.()
        }}
      />
    </Panel>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="txt-compact-small-plus text-ui-fg-base">{title}</h3>
      {children}
    </section>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="txt-compact-xsmall text-ui-fg-subtle">{label}</dt>
      <dd className="txt-compact-small mt-0.5 break-words text-ui-fg-base">{children}</dd>
    </div>
  )
}

function Facts({
  order,
  commerce,
  orderId,
  linkToOrder,
}: {
  order: OrderDetail | null
  commerce: CommerceInfo | null
  orderId: string
  linkToOrder: boolean
}) {
  const f = order?.financials
  return (
    <dl className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-x-4 gap-y-3">
      {linkToOrder && (
        <Fact label="Customer">
          {order?.customer_email || "-"}
          {commerce && (
            <Link to={`/orders/${orderId}`} className={clx(linkClass, "block")}>
              Open order
            </Link>
          )}
        </Fact>
      )}
      <Fact label="Payment">
        {commerce ? (
          commerce.captured > 0 ? (
            <>
              {money(commerce.captured, commerce.currency)} paid
              {commerce.refunded > 0 && <span className="block text-ui-fg-subtle">{money(commerce.refunded, commerce.currency)} refunded</span>}
            </>
          ) : commerce.uncaptured_payments > 0 ? (
            "Authorized, not captured"
          ) : commerce.order_cancelled ? (
            "Released"
          ) : (
            "Not paid"
          )
        ) : (
          "No shop order (sample data)"
        )}
      </Fact>
      {order && f && (
        <>
          <Fact label={`Supplier cost${f.is_estimate ? " (estimate)" : ""}`}>{moneyMinor(f.cost_minor, f.cost_currency || order.currency)}</Fact>
          <Fact label={`Margin${f.is_estimate ? " (estimate)" : ""}`}>
            {f.margin_minor === null ? (
              <span className="text-ui-fg-subtle">{f.margin_unavailable_reason || "Not available"}</span>
            ) : (
              <>
                {moneyMinor(f.margin_minor, order.currency)}
                {f.margin_pct !== null && <span className="text-ui-fg-subtle"> ({f.margin_pct}%)</span>}
              </>
            )}
          </Fact>
          {!linkToOrder && <Fact label="Ships to">{order.destination_country || "-"}</Fact>}
          {order.scheduled_submit_after && order.status === "scheduled" && (
            <Fact label="Goes to the supplier">{dateTime(order.scheduled_submit_after)}</Fact>
          )}
          {order.cancelled_at && (
            <Fact label="Production canceled">
              {dateTime(order.cancelled_at)}
              {order.cancel_reason && <span className="block text-ui-fg-subtle">{order.cancel_reason}</span>}
            </Fact>
          )}
        </>
      )}
    </dl>
  )
}

function LineCard({
  line,
  currency,
  canReroute,
  busy,
  onReroute,
}: {
  line: LineDetail
  currency: string
  canReroute: boolean
  busy: string | null
  onReroute: (supplier: string) => Promise<void>
}) {
  const others = line.eligible_suppliers.filter((s) => s !== line.supplier_code)
  const [target, setTarget] = useState<string | null>(null)
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-ui-border-base p-3">
      <div className="flex flex-wrap items-start gap-3">
        {line.preview_svg && (
          <div
            className="size-20 shrink-0 overflow-hidden rounded-md border border-ui-border-base bg-ui-bg-subtle [&>svg]:size-full"
            role="img"
            aria-label={`Preview of ${line.product_title}`}
            dangerouslySetInnerHTML={{ __html: line.preview_svg }}
          />
        )}
        <div className="txt-compact-small min-w-[12rem] flex-1 text-ui-fg-subtle">
          <p className="font-medium text-ui-fg-base">
            {line.product_title} {line.manual_review && <StatusBadge color="orange">Check by hand</StatusBadge>}
          </p>
          <p className="mt-0.5">
            {line.variant_title || line.variant_key || "Standard"}, quantity {line.quantity}
          </p>
          <p className="mt-0.5">
            Supplier {line.supplier_code || "not chosen"}, SKU {line.supplier_sku || "not set"}, cost{" "}
            {moneyMinor(line.cost_minor, line.cost_currency || currency)}
            {line.cost_is_placeholder ? " (sample value)" : ""}
          </p>
          {line.routing_reason && <p className="mt-0.5 break-words">{line.routing_reason}</p>}
        </div>
        {line.print_file_download_url && (
          <Button size="small" variant="secondary" asChild>
            <a href={line.print_file_download_url} target="_blank" rel="noopener noreferrer">
              Print file
              {line.print_width_px && line.print_height_px ? ` (${line.print_width_px} x ${line.print_height_px})` : ""}
            </a>
          </Button>
        )}
      </div>
      {line.answers.length > 0 && (
        <dl className="txt-compact-small grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 rounded-md bg-ui-bg-subtle px-3 py-2">
          {line.answers.map((a, i) => (
            <div key={i} className="contents">
              <dt className="text-ui-fg-subtle">{a.label}</dt>
              <dd className="break-words text-ui-fg-base">{a.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {line.manual_review_reasons.length > 0 && (
        <p className="txt-compact-small text-ui-tag-orange-text">{line.manual_review_reasons.join("; ")}</p>
      )}
      {canReroute && others.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="txt-compact-small text-ui-fg-subtle">Move to another supplier:</span>
          <Segmented label="New supplier" value={target ?? ""} options={others.map((s) => ({ value: s, label: s }))} onChange={setTarget} />
          <Button
            size="small"
            variant="secondary"
            disabled={!target || busy !== null}
            isLoading={busy === `reroute:${line.id}`}
            onClick={() => target && void onReroute(target)}
          >
            Move
          </Button>
        </div>
      )}
    </div>
  )
}

function RequestCard({
  request: r,
  busy,
  onConfirmUpload,
  onReissue,
}: {
  request: RequestDetail
  busy: string | null
  onConfirmUpload: () => Promise<void>
  onReissue: () => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const status = fulfilmentStatus(r.status)
  return (
    <div className="txt-compact-small flex flex-col gap-2 rounded-lg border border-ui-border-base p-3 text-ui-fg-subtle">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="flex flex-wrap items-center gap-2 font-medium text-ui-fg-base">
            {r.supplier_name} <StatusBadge color={status.color}>{status.label}</StatusBadge>
            {r.is_dry_run && <StatusBadge color="orange">Dry run, not a real order</StatusBadge>}
          </p>
          <p className="mt-0.5">
            Ships from {r.ship_from_country}, reference {r.supplier_reference || "none yet"}
            {(r.generation ?? 1) > 1 ? `, attempt ${r.generation}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-1">
          {r.status === "exported" && (
            <Button size="small" disabled={busy !== null} isLoading={busy === `confirm:${r.id}`} onClick={() => void onConfirmUpload()}>
              Confirm upload
            </Button>
          )}
          {r.has_manual_export && r.manual_export_url && (
            <Button size="small" variant="secondary" asChild>
              <a href={r.manual_export_url}>Download CSV</a>
            </Button>
          )}
          {r.status !== "cancelled" && r.status !== "delivered" && (
            <Button size="small" variant="transparent" disabled={busy !== null} isLoading={busy === `links:${r.id}`} onClick={() => void onReissue()}>
              New file links
            </Button>
          )}
          <Button size="small" variant="transparent" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Hide data sent" : "Show data sent"}
          </Button>
        </div>
      </div>
      {r.tracking_number && (
        <p className="text-ui-fg-base">
          {r.tracking_carrier || "Carrier"}{" "}
          {r.tracking_url && /^https?:/i.test(r.tracking_url) ? (
            <a href={r.tracking_url} target="_blank" rel="noopener noreferrer" className={linkClass}>
              {r.tracking_number}
            </a>
          ) : (
            r.tracking_number
          )}
          {r.shipped_at && `, shipped ${dateTime(r.shipped_at)}`}
          {r.shipped_email_sent_at && ", customer emailed"}
        </p>
      )}
      {r.error_message && r.status !== "cancelled" && <p className="break-words text-ui-tag-red-text">{r.error_message}</p>}
      {open && (
        <pre className="txt-compact-xsmall max-h-72 overflow-auto rounded-md bg-ui-bg-subtle p-3 font-mono text-ui-fg-base">
          {JSON.stringify(r.payload_json || {}, null, 2)}
        </pre>
      )}
    </div>
  )
}

const ACTION: Record<string, string> = {
  state_change: "Status changed",
  cancel_request: "Cancellation started",
  cancel_rejected: "Cancellation refused",
  commerce_cancel: "Order canceled and refunded",
  manual_tracking_import: "Tracking imported",
}

function History({ entries }: { entries: AuditEntry[] }) {
  const [all, setAll] = useState(false)
  if (entries.length === 0) return null
  const shown = all ? entries : entries.slice(0, 5)
  return (
    <Section title={`History (${count(entries.length)})`}>
      <div className="rounded-lg border border-ui-border-base">
        <DataTable head={[{ label: "When" }, { label: "Who" }, { label: "What" }]}>
          {shown.map((a) => (
            <tr key={a.id}>
              <Cell className="whitespace-nowrap">{dateTime(a.created_at)}</Cell>
              <Cell className="whitespace-nowrap">{a.actor.startsWith("admin") ? "Admin" : a.actor === "customer" || a.actor.startsWith("customer:") ? "Customer" : "System"}</Cell>
              <Cell className="w-full min-w-40 break-words">
                <span className="text-ui-fg-base">
                  {ACTION[a.action] ?? a.action.replace(/_/g, " ")}
                  {a.action === "state_change" && a.to_state && a.to_state !== a.from_state && ` to ${fulfilmentStatus(a.to_state).label.toLowerCase()}`}
                </span>
                {a.reason && <span className="block">{attentionReason(a.reason)}</span>}
              </Cell>
            </tr>
          ))}
        </DataTable>
        {entries.length > 5 && (
          <div className="border-t border-ui-border-base px-2 py-1">
            <Button size="small" variant="transparent" onClick={() => setAll(!all)}>
              {all ? "Show fewer" : `Show all ${entries.length}`}
            </Button>
          </div>
        )}
      </div>
    </Section>
  )
}
