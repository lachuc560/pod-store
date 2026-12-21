import { defineRouteConfig } from "@medusajs/admin-sdk"
import { ExclamationCircle } from "@medusajs/icons"
import { Button, StatusBadge, toast, usePrompt } from "@medusajs/ui"
import { useState } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { Cell, DataTable, EmptyNote, ErrorNote, LoadingRows, PageHeader, Pager, Panel, Segmented, linkClass } from "../../components/kit"
import { adminApi, errorText, useAdminData } from "../../lib/api"
import { ago, dateTime, money } from "../../lib/format"

type Tab = "payments" | "refunds" | "tasks" | "emails"
interface Item {
  id: string
  order_id: string | null
  display_id: number | null
  email: string | null
  created_at: string
  amount?: string
  currency?: string
  is_test?: boolean
  task?: string
  attempts?: number
  last_error?: string | null
  source?: "outbox" | "notification"
  template?: string
  status?: string
  can_resend?: boolean
}
interface Data {
  tab: Tab
  counts: Record<Tab, number>
  items: Item[]
  total: number
  page: number
  limit: number
}

export const config = defineRouteConfig({ label: "Problems", icon: ExclamationCircle, rank: 7 })

const TABS: Record<Tab, { label: string; help: string; empty: string }> = {
  payments: {
    label: "Uncaptured payments",
    help: "The bank is holding the money but the shop has not taken it. Open the order and press Capture payment, or cancel the order. Oldest first, because card holds expire after a few days.",
    empty: "Every authorized payment is captured or released.",
  },
  refunds: {
    label: "Refunds owed",
    help: "These orders are canceled but the customer has not been paid back in full. Open the order, then use Cancel order in the Fulfillment section to retry the refund.",
    empty: "No canceled order is waiting for a refund.",
  },
  tasks: {
    label: "Order tasks",
    help: "Work that runs after checkout and gave up after 10 tries. Retry puts the task back in the queue, and it runs within a minute.",
    empty: "No order task has failed.",
  },
  emails: {
    label: "Emails",
    help: "Emails that did not reach the customer. Failed support replies are on the Support page.",
    empty: "No email has failed.",
  },
}
const TASK: Record<string, string> = {
  load_confirmation: "Prepare order confirmation",
  send_confirmation_email: "Send confirmation email",
  bind_uploads: "Attach customer photos to the order",
}
const TEMPLATE: Record<string, string> = {
  "order-shipped": "Shipping update",
  "review-invite": "Review invitation",
  "order-cancelled": "Order canceled",
  "support-ticket-confirmation": "Support request received",
  "customer-password-reset": "Password reset",
  "newsletter-welcome": "Newsletter welcome",
  "cart-reminder": "Cart reminder",
}

export default function ProblemsPage() {
  const [params, setParams] = useSearchParams()
  const tab = (params.get("tab") as Tab) in TABS ? (params.get("tab") as Tab) : "payments"
  const page = Math.max(1, Number(params.get("page")) || 1)
  const { data, error, loading, reload } = useAdminData<Data>(`/admin/problems?tab=${tab}&page=${page}`)
  const shown = data?.tab === tab ? data : null

  return (
    <div className="flex flex-col gap-3">
      <PageHeader title="Problems">{TABS[tab].help}</PageHeader>
      <Segmented
        label="Kind of problem"
        value={tab}
        options={(Object.keys(TABS) as Tab[]).map((t) => ({ value: t, label: TABS[t].label, count: data?.counts[t] }))}
        onChange={(t) => setParams({ tab: t })}
      />
      {error && <ErrorNote message={error} onRetry={() => void reload()} />}
      <Panel flush>
        {!shown ? (
          error && !loading ? null : <LoadingRows />
        ) : shown.items.length === 0 ? (
          <EmptyNote title={TABS[tab].empty} />
        ) : (
          <Rows tab={tab} items={shown.items} onChanged={reload} />
        )}
        {shown && <Pager page={page} limit={shown.limit} total={shown.total} onPage={(n) => setParams({ tab, page: String(n) })} />}
      </Panel>
    </div>
  )
}

function OrderLink({ item }: { item: Item }) {
  if (!item.order_id) return <>-</>
  if (!item.display_id) return <span className="break-all">{item.order_id}</span>
  return (
    <Link className={linkClass} to={`/orders/${item.order_id}`}>
      #{item.display_id}
    </Link>
  )
}

function Rows({ tab, items, onChanged }: { tab: Tab; items: Item[]; onChanged: () => Promise<void> }) {
  if (tab === "payments" || tab === "refunds") {
    return (
      <DataTable
        head={[{ label: "Order" }, { label: "Customer" }, { label: tab === "payments" ? "Held since" : "Canceled" }, { label: tab === "payments" ? "On hold" : "Owed", right: true }]}
      >
        {items.map((i) => (
          <tr key={i.id}>
            <Cell className="whitespace-nowrap">
              <OrderLink item={i} /> {i.is_test && <span className="text-ui-fg-muted">test payment</span>}
            </Cell>
            <Cell className="break-all">{i.email}</Cell>
            <Cell className="whitespace-nowrap">
              {dateTime(i.created_at)} <span className="hidden text-ui-fg-muted xl:inline">({ago(i.created_at)})</span>
            </Cell>
            <Cell right className="text-ui-fg-base">
              {money(Number(i.amount), i.currency)}
            </Cell>
          </tr>
        ))}
      </DataTable>
    )
  }
  return (
    <DataTable head={[{ label: tab === "tasks" ? "Task" : "Email" }, { label: "Order" }, { label: "Customer" }, { label: "Last try" }, { label: "Error" }, { label: "" }]}>
      {items.map((i) => (
        <tr key={i.id}>
          <Cell className="whitespace-nowrap text-ui-fg-base">
            {tab === "tasks" ? (TASK[i.task ?? ""] ?? i.task) : (TEMPLATE[i.template ?? ""] ?? i.template)}
            {i.status === "needs_attention" && (
              <span className="ml-2">
                <StatusBadge color="orange">May have arrived</StatusBadge>
              </span>
            )}
          </Cell>
          <Cell>
            <OrderLink item={i} />
          </Cell>
          <Cell className="break-all">{i.email || "-"}</Cell>
          <Cell className="whitespace-nowrap">{dateTime(i.created_at)}</Cell>
          <Cell className="min-w-48 max-w-96 break-words">{i.last_error || "The mail server did not accept it."}</Cell>
          <Cell right>
            <RetryButtons tab={tab} item={i} onChanged={onChanged} />
          </Cell>
        </tr>
      ))}
    </DataTable>
  )
}

function RetryButtons({ tab, item, onChanged }: { tab: "tasks" | "emails"; item: Item; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null)
  const prompt = usePrompt()
  const unknown = item.status === "needs_attention"

  async function run(action: "retry" | "dismiss") {
    if (action === "retry" && unknown) {
      const ok = await prompt({
        title: "Send this email again?",
        description: "The server stopped while sending it, so the customer may already have it and could receive it twice.",
        confirmText: "Send again",
        cancelText: "Do not send",
        variant: "confirmation",
      })
      if (!ok) return
    }
    setBusy(action)
    try {
      if (tab === "tasks") await adminApi("/admin/problems/tasks/retry", { method: "POST", body: { id: item.id } })
      else
        await adminApi("/admin/problems/emails/retry", {
          method: "POST",
          body: { id: item.id, source: item.source, action, confirm_resend: unknown },
        })
      toast.success(
        action === "dismiss" ? "Removed from the list" : item.source === "notification" ? "Email sent" : "Back in the queue",
        action === "retry" && item.source !== "notification" ? { description: "It runs within a minute." } : undefined
      )
    } catch (err) {
      toast.error("That did not work", { description: errorText(err) })
    } finally {
      await onChanged()
      setBusy(null)
    }
  }

  if (tab === "emails" && !item.can_resend) return <span className="text-ui-fg-muted">Cannot be resent. The customer can ask again.</span>
  return (
    <span className="inline-flex gap-1">
      {item.source === "outbox" && (
        <Button size="small" variant="transparent" disabled={busy !== null} isLoading={busy === "dismiss"} onClick={() => void run("dismiss")}>
          Dismiss
        </Button>
      )}
      <Button size="small" variant="secondary" disabled={busy !== null} isLoading={busy === "retry"} onClick={() => void run("retry")}>
        {tab === "tasks" ? "Retry" : "Send again"}
      </Button>
    </span>
  )
}
