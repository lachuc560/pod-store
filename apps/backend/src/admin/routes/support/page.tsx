import { defineRouteConfig } from "@medusajs/admin-sdk"
import { ChatBubbleLeftRight, Photo } from "@medusajs/icons"
import { Button, Label, Skeleton, StatusBadge, Text, Textarea, clx, toast, usePrompt } from "@medusajs/ui"
import { useRef, useState } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { EmptyNote, ErrorNote, LoadingRows, PageHeader, Pager, Panel, SearchBox, Segmented, linkClass } from "../../components/kit"
import { ApiError, adminApi, errorText, useAdminData, useDebounced } from "../../lib/api"
import { ago, count, dateTime } from "../../lib/format"

type TicketStatus = "new" | "open" | "closed"
interface TicketRow {
  id: string
  ticket_number: string
  topic: string
  order_number: string | null
  email: string
  message_preview: string
  has_photo: boolean
  status: TicketStatus
  created_at: string
  reply_count: number
  has_failed_reply: boolean
}
interface TicketList {
  tickets: TicketRow[]
  counts: Record<TicketStatus | "all" | "failed", number>
  total: number
  page: number
  limit: number
}
interface Reply {
  id: string
  body: string
  to_email: string
  author_name: string | null
  status: "pending" | "sending" | "sent" | "failed" | "unknown"
  sent_at: string | null
  last_error: string | null
  created_at: string
}
interface TicketDetail {
  ticket: {
    id: string
    ticket_number: string
    topic_label: string
    order_number: string | null
    product_handle: string | null
    product_title: string | null
    email: string
    message: string
    photo_upload_id: string | null
    status: TicketStatus
    reply_note: string | null
    created_at: string
  }
  replies: Reply[]
  order: { id: string; display_id: number; status: string; created_at: string; email_matches: boolean } | null
  other_tickets: Array<{ id: string; ticket_number: string; topic_label: string; status: TicketStatus; created_at: string }>
}

export const config = defineRouteConfig({ label: "Support", icon: ChatBubbleLeftRight, rank: 3 })

const TOPIC: Record<string, string> = {
  "order-status": "Order status",
  "damaged-item": "Damaged or wrong item",
  personalisation: "Personalization",
  shipping: "Shipping",
  returns: "Returns and refunds",
  "report-design": "Reported design",
  other: "Other",
}
const STATUS: Record<TicketStatus, { label: string; color: "orange" | "blue" | "grey" }> = {
  new: { label: "New", color: "orange" },
  open: { label: "Open", color: "blue" },
  closed: { label: "Closed", color: "grey" },
}
const MAX_REPLY = 4000

export default function SupportPage() {
  const [params, setParams] = useSearchParams()
  const failedOnly = params.get("failed") === "1"
  const rawStatus = params.get("status")
  const tab = failedOnly ? "failed" : rawStatus === "new" || rawStatus === "open" || rawStatus === "closed" ? rawStatus : "all"
  const page = Math.max(1, Number(params.get("page")) || 1)
  const selected = params.get("ticket")
  const [search, setSearch] = useState(params.get("q") ?? "")
  const q = useDebounced(search)

  const query = new URLSearchParams({ page: String(page), limit: "25" })
  if (tab === "failed") query.set("failed", "1")
  else if (tab !== "all") query.set("status", tab)
  if (q.trim()) query.set("q", q.trim())
  const list = useAdminData<TicketList>(`/admin/support/tickets?${query}`)

  const update = (values: Record<string, string | null>) =>
    setParams((p) => {
      for (const [k, v] of Object.entries(values)) v === null ? p.delete(k) : p.set(k, v)
      return p
    })
  const current = selected ?? list.data?.tickets[0]?.id ?? null
  const counts = list.data?.counts

  return (
    <div className="flex flex-col gap-3">
      <PageHeader
        title="Support"
        actions={
          <SearchBox
            label="Search email, ticket or order number"
            value={search}
            onChange={(v) => {
              setSearch(v)
              update({ page: null, ticket: null })
            }}
          />
        }
      >
        Messages from the contact form. Replies go to the customer by email.
      </PageHeader>
      <Segmented
        label="Ticket status"
        value={tab}
        options={[
          { value: "all", label: "All", count: counts?.all },
          { value: "new", label: "New", count: counts?.new },
          { value: "open", label: "Open", count: counts?.open },
          { value: "closed", label: "Closed", count: counts?.closed },
          ...(counts?.failed || tab === "failed" ? [{ value: "failed" as const, label: "Reply not sent", count: counts?.failed }] : []),
        ]}
        onChange={(v) =>
          update({ status: v === "all" || v === "failed" ? null : v, failed: v === "failed" ? "1" : null, page: null, ticket: null })
        }
      />
      {list.error && <ErrorNote message={list.error} onRetry={() => void list.reload()} />}
      <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-[340px_minmax(0,1fr)]">
        <Panel flush>
          {!list.data ? (
            list.error ? null : <LoadingRows />
          ) : list.data.tickets.length === 0 ? (
            <EmptyNote title={q ? "No tickets match your search" : "No tickets here"}>
              {q ? "Try the full email address, or the number without the # sign." : "New messages from customers appear in this list."}
            </EmptyNote>
          ) : (
            <ul className={clx(list.loading && "opacity-60")}>
              {list.data.tickets.map((t) => (
                <li key={t.id} className="border-b border-ui-border-base last:border-b-0">
                  <button
                    type="button"
                    aria-pressed={t.id === current}
                    onClick={() => update({ ticket: t.id })}
                    className={clx(
                      "txt-compact-small block w-full px-4 py-2 text-left outline-none transition-fg focus-visible:shadow-borders-focus",
                      t.id === current ? "bg-ui-bg-highlight" : "hover:bg-ui-bg-base-hover"
                    )}
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium text-ui-fg-base">{t.email}</span>
                      <StatusBadge className="shrink-0" color={t.has_failed_reply ? "red" : STATUS[t.status].color}>
                        {t.has_failed_reply ? "Reply not sent" : STATUS[t.status].label}
                      </StatusBadge>
                    </span>
                    <span className="mt-0.5 block truncate text-ui-fg-subtle">{t.message_preview}</span>
                    <span className="txt-compact-xsmall mt-0.5 flex items-center gap-1 text-ui-fg-muted">
                      <span className="truncate">
                        {TOPIC[t.topic] ?? t.topic} · {t.ticket_number}
                        {t.order_number ? ` · order ${t.order_number}` : ""}
                        {t.reply_count ? ` · ${t.reply_count} sent` : ""}
                      </span>
                      {t.has_photo && <Photo className="shrink-0" aria-label="Has a photo" />}
                      <span className="ml-auto shrink-0">{ago(t.created_at)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {list.data && <Pager page={page} limit={list.data.limit} total={list.data.total} onPage={(n) => update({ page: String(n), ticket: null })} />}
        </Panel>
        {current ? (
          <TicketView key={current} id={current} onChanged={() => void list.reload()} onOpen={(id) => update({ ticket: id })} />
        ) : null}
      </div>
    </div>
  )
}

function TicketView({ id, onChanged, onOpen }: { id: string; onChanged: () => void; onOpen: (id: string) => void }) {
  const { data, error, reload } = useAdminData<TicketDetail>(`/admin/support/tickets/${encodeURIComponent(id)}`)
  const [busy, setBusy] = useState(false)
  if (!data) {
    return error ? (
      <ErrorNote message={error} onRetry={() => void reload()} />
    ) : (
      <Panel flush>
        <LoadingRows rows={8} />
      </Panel>
    )
  }
  const { ticket, replies, order, other_tickets } = data
  const refresh = async () => {
    await reload()
    onChanged()
  }

  async function setStatus(status: TicketStatus) {
    setBusy(true)
    try {
      await adminApi(`/admin/support/tickets/${encodeURIComponent(id)}`, { method: "PATCH", body: { status } })
      await refresh()
    } catch (err) {
      toast.error("Status not changed", { description: errorText(err) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {error && <ErrorNote message={error} onRetry={() => void reload()} />}
      <Panel
        title={`${ticket.ticket_number}: ${ticket.topic_label}`}
        aside={
          <div className="flex items-center gap-2">
            <StatusBadge color={STATUS[ticket.status].color}>{STATUS[ticket.status].label}</StatusBadge>
            <Button size="small" variant="secondary" isLoading={busy} onClick={() => void setStatus(ticket.status === "closed" ? "open" : "closed")}>
              {ticket.status === "closed" ? "Reopen" : "Close ticket"}
            </Button>
          </div>
        }
      >
        <dl className="txt-compact-small grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
          <dt className="text-ui-fg-subtle">From</dt>
          <dd className="break-words text-ui-fg-base">{ticket.email}</dd>
          <dt className="text-ui-fg-subtle">Received</dt>
          <dd className="text-ui-fg-base">{dateTime(ticket.created_at)}</dd>
          <dt className="text-ui-fg-subtle">Order</dt>
          <dd className="text-ui-fg-base">
            {order ? (
              <>
                <Link className={linkClass} to={`/orders/${order.id}`}>
                  #{order.display_id}
                </Link>{" "}
                placed {dateTime(order.created_at)}
                {order.status === "canceled" ? ", canceled" : ""}
                {!order.email_matches && (
                  <span className="block text-ui-tag-orange-text">
                    This order was placed with a different email address. Do not share order details until you know who is writing.
                  </span>
                )}
              </>
            ) : ticket.order_number ? (
              `${ticket.order_number} (no order with this number)`
            ) : (
              "Not given"
            )}
          </dd>
          {(ticket.product_title || ticket.product_handle) && (
            <>
              <dt className="text-ui-fg-subtle">Product</dt>
              <dd className="break-words text-ui-fg-base">{ticket.product_title || ticket.product_handle}</dd>
            </>
          )}
        </dl>
        <p className="txt-medium mt-3 whitespace-pre-wrap break-words border-t border-ui-border-base pt-3 text-ui-fg-base">{ticket.message}</p>
        {ticket.photo_upload_id && <TicketPhoto uploadId={ticket.photo_upload_id} />}
      </Panel>
      <Panel title="Replies" aside={replies.length ? count(replies.length) : undefined} flush>
        {replies.length === 0 ? (
          <Text size="small" className="px-4 py-3 text-ui-fg-subtle">
            No reply sent yet.
          </Text>
        ) : (
          <ol>
            {replies.map((r) => (
              <ReplyItem key={r.id} ticketId={ticket.id} reply={r} onChanged={refresh} />
            ))}
          </ol>
        )}
        <ReplyForm ticketId={ticket.id} email={ticket.email} onSent={refresh} />
      </Panel>
      <div className="grid grid-cols-1 items-start gap-3 xl:grid-cols-2">
        <InternalNote ticketId={ticket.id} note={ticket.reply_note} />
        {other_tickets.length > 0 && (
          <Panel title="Other tickets from this address" flush>
            <ul>
              {other_tickets.map((t) => (
                <li key={t.id} className="border-b border-ui-border-base last:border-b-0">
                  <button
                    type="button"
                    onClick={() => onOpen(t.id)}
                    className="txt-compact-small flex w-full items-center justify-between gap-2 px-4 py-2 text-left outline-none hover:bg-ui-bg-base-hover focus-visible:shadow-borders-focus"
                  >
                    <span className="truncate text-ui-fg-base">{t.topic_label}</span>
                    <span className="shrink-0 text-ui-fg-subtle">
                      {STATUS[t.status].label}, {ago(t.created_at)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </div>
    </div>
  )
}

/** The link is signed and expires, so it is fetched when the ticket opens. */
function TicketPhoto({ uploadId }: { uploadId: string }) {
  const { data, error, reload } = useAdminData<{ url: string; width: number; height: number }>(
    `/admin/pod/uploads/${encodeURIComponent(uploadId)}/signed-url`
  )
  const [broken, setBroken] = useState(false)
  if (error || broken) {
    return (
      <div className="mt-3">
        <ErrorNote
          message={error ?? "The customer's photo could not be loaded. The file may no longer be stored."}
          onRetry={() => {
            setBroken(false)
            void reload()
          }}
        />
      </div>
    )
  }
  if (!data) return <Skeleton className="mt-3 h-48 w-64 rounded-md" />
  return (
    <a href={data.url} target="_blank" rel="noreferrer" className="mt-3 inline-block rounded-md outline-none focus-visible:shadow-borders-focus">
      <img
        src={data.url}
        width={data.width}
        height={data.height}
        alt="Photo sent by the customer"
        onError={() => setBroken(true)}
        className="h-auto max-h-72 w-auto max-w-full rounded-md border border-ui-border-base"
      />
    </a>
  )
}

const REPLY_STATUS = {
  pending: { label: "Waiting to send", color: "orange" },
  sending: { label: "Sending", color: "orange" },
  sent: { label: "Sent", color: "green" },
  failed: { label: "Not sent", color: "red" },
  unknown: { label: "May not have arrived", color: "red" },
} as const

function ReplyItem({ ticketId, reply, onChanged }: { ticketId: string; reply: Reply; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const prompt = usePrompt()
  const status = REPLY_STATUS[reply.status]
  const canRetry = reply.status === "failed" || reply.status === "unknown" || reply.status === "pending"

  async function retry() {
    const unknown = reply.status === "unknown"
    if (
      unknown &&
      !(await prompt({
        title: "Send this reply again?",
        description: "The connection dropped while sending, so the customer may already have it and could receive it twice.",
        confirmText: "Send again",
        cancelText: "Do not send",
        variant: "confirmation",
      }))
    )
      return
    setBusy(true)
    try {
      await adminApi(`/admin/support/tickets/${encodeURIComponent(ticketId)}/replies/${encodeURIComponent(reply.id)}/retry`, {
        method: "POST",
        body: { confirm_resend: unknown },
      })
      toast.success("Reply sent")
    } catch (err) {
      toast.error("Reply not sent", { description: replyError(err) })
    } finally {
      await onChanged()
      setBusy(false)
    }
  }

  return (
    <li className="border-b border-ui-border-base px-4 py-3">
      <div className="txt-compact-small flex flex-wrap items-center justify-between gap-2 text-ui-fg-subtle">
        <span>
          <span className="font-medium text-ui-fg-base">{reply.author_name || "Shop"}</span> to {reply.to_email},{" "}
          {dateTime(reply.sent_at ?? reply.created_at)}
        </span>
        <span className="flex items-center gap-2">
          <StatusBadge color={status.color}>{status.label}</StatusBadge>
          {canRetry && (
            <Button size="small" variant="secondary" isLoading={busy} onClick={() => void retry()}>
              Send again
            </Button>
          )}
        </span>
      </div>
      <p className="txt-small mt-1.5 whitespace-pre-wrap break-words text-ui-fg-base">{reply.body}</p>
      {reply.last_error && <p className="txt-compact-small mt-1.5 break-words text-ui-tag-red-text">{reply.last_error}</p>}
    </li>
  )
}

function replyError(err: unknown): string {
  const reply = err instanceof ApiError ? (err.body.reply as Reply | undefined) : undefined
  return reply?.last_error || errorText(err)
}

const newKey = () => `reply-${crypto.randomUUID()}`

function ReplyForm({ ticketId, email, onSent }: { ticketId: string; email: string; onSent: () => Promise<void> }) {
  const [body, setBody] = useState("")
  const [busy, setBusy] = useState<"send" | "close" | null>(null)
  const [error, setError] = useState<string | null>(null)
  // One key per written reply. It only changes once the server has stored that reply, so a
  // double click or a retry after a lost connection can never send a second email.
  const key = useRef(newKey())

  async function send(closeTicket: boolean) {
    if (busy || !body.trim()) return
    setBusy(closeTicket ? "close" : "send")
    setError(null)
    try {
      await adminApi(`/admin/support/tickets/${encodeURIComponent(ticketId)}/replies`, {
        method: "POST",
        body: { body, idempotency_key: key.current, close_ticket: closeTicket },
      })
      toast.success(`Reply sent to ${email}`)
      key.current = newKey()
      setBody("")
      setBusy(null)
      await onSent()
    } catch (err) {
      const stored = err instanceof ApiError && Boolean(err.body.reply)
      setError(`The reply was not sent. ${replyError(err)}${stored ? " It is saved above, where you can send it again." : ""}`)
      if (stored) {
        key.current = newKey()
        setBody("")
        await onSent()
      } else if (err instanceof ApiError && err.status === 409) {
        key.current = newKey()
      }
    } finally {
      setBusy(null)
    }
  }

  return (
    <form
      className="flex flex-col gap-2 px-4 py-3"
      onSubmit={(e) => {
        e.preventDefault()
        void send(false)
      }}
    >
      <Label htmlFor="support-reply" size="small" weight="plus">
        Reply to {email}
      </Label>
      <Textarea
        id="support-reply"
        rows={5}
        maxLength={MAX_REPLY}
        value={body}
        disabled={busy !== null}
        onChange={(e) => {
          setBody(e.target.value)
          setError(null)
        }}
      />
      {error && <ErrorNote message={error} />}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Text size="xsmall" className="tabular-nums text-ui-fg-muted">
          {body.length > MAX_REPLY - 500 ? `${MAX_REPLY - body.length} characters left` : "The ticket number is added for you."}
        </Text>
        <div className="flex gap-2">
          <Button type="button" size="small" variant="secondary" disabled={!body.trim() || busy !== null} isLoading={busy === "close"} onClick={() => void send(true)}>
            Send and close
          </Button>
          <Button type="submit" size="small" disabled={!body.trim() || busy !== null} isLoading={busy === "send"}>
            Send reply
          </Button>
        </div>
      </div>
    </form>
  )
}

function InternalNote({ ticketId, note }: { ticketId: string; note: string | null }) {
  const [text, setText] = useState(note ?? "")
  const [saved, setSaved] = useState(note ?? "")
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    try {
      await adminApi(`/admin/support/tickets/${encodeURIComponent(ticketId)}`, { method: "PATCH", body: { reply_note: text } })
      setSaved(text)
      toast.success("Note saved")
    } catch (err) {
      toast.error("Note not saved", { description: errorText(err) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel title="Internal note" aside="Never sent to the customer">
      <Textarea rows={3} maxLength={4000} aria-label="Internal note" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="mt-2 flex justify-end">
        <Button size="small" variant="secondary" disabled={text === saved} isLoading={busy} onClick={() => void save()}>
          Save note
        </Button>
      </div>
    </Panel>
  )
}
