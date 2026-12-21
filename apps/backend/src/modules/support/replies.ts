import { errorMessage } from "../../lib/error-message"
import { randomBytes } from "node:crypto"
import type { MedusaContainer } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { escapeHtml } from "@pod-store/personalizer"
import { emailLink, emailParagraph, renderEmailLayout } from "../../lib/emails/layout"
import { resolveStoreUrl } from "../../lib/store-url"
import { getTopicLabel, SupportTicketError } from "./service"

export interface SqlRunner {
  raw: (sql: string, params?: unknown[]) => Promise<{ rows?: Array<Record<string, unknown>> }>
}

export type ReplyStatus = "pending" | "sending" | "sent" | "failed" | "unknown"

export interface SupportReplyRow {
  id: string
  ticket_id: string
  body: string
  to_email: string
  author_name: string | null
  status: ReplyStatus
  attempts: number
  sent_at: string | null
  last_error: string | null
  created_at: string
}

export const MAX_REPLY_LENGTH = 4000
/** A row still "sending" after this long lost its process; nobody knows if the mail left. */
export const REPLY_SEND_LEASE_SECONDS = 120
const SEND_TIMEOUT_MS = 45_000
const REPLY_KEY_RE = /^[a-zA-Z0-9_.:-]{8,128}$/

const REPLY_COLUMNS = `"id", "ticket_id", "body", "to_email", "author_name", "attempts", "sent_at", "created_at",
  case when "status" = 'sending' and "claimed_at" < now() - interval '${REPLY_SEND_LEASE_SECONDS} seconds'
       then 'unknown' else "status" end as "status",
  case when "status" = 'sending' and "claimed_at" < now() - interval '${REPLY_SEND_LEASE_SECONDS} seconds'
       then 'The server stopped while sending. The email may or may not have gone out.' else "last_error" end as "last_error"`

export function validateReplyInput(
  raw: unknown
):
  | { ok: true; body: string; idempotencyKey: string; closeTicket: boolean }
  | { ok: false; error: string } {
  const obj = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const body = typeof obj.body === "string" ? obj.body.replace(/\r\n/g, "\n").trim() : ""
  if (!body) return { ok: false, error: "Write a reply first." }
  if (body.length > MAX_REPLY_LENGTH) {
    return { ok: false, error: `Replies can be up to ${MAX_REPLY_LENGTH.toLocaleString("en-US")} characters.` }
  }
  const key = typeof obj.idempotency_key === "string" ? obj.idempotency_key.trim() : ""
  if (!REPLY_KEY_RE.test(key)) {
    return { ok: false, error: "idempotency_key is required (8 to 128 letters, numbers, dashes)." }
  }
  return { ok: true, body, idempotencyKey: key, closeTicket: obj.close_ticket === true }
}

/**
 * Splits errors into "not sent" and "nobody knows". A dropped or timed out connection may
 * have delivered the message, so it must never be retried without a person deciding to.
 */
export function classifySendError(err: unknown): "failed" | "unknown" {
  const text = errorMessage(err)
  return /timed? ?out|closed unexpectedly|ECONNRESET|EPIPE|socket hang up/i.test(text)
    ? "unknown"
    : "failed"
}

export function renderSupportReplyEmailHtml(input: {
  storeName: string
  storefrontUrl: string
  ticketNumber: string
  topic: string
  orderNumber: string | null
  body: string
}): string {
  const order = input.orderNumber ? input.orderNumber.replace(/^#/, "") : null
  const supportUrl = `${input.storefrontUrl.replace(/\/+$/, "")}/support${
    order ? `?order=${encodeURIComponent(order)}` : ""
  }`
  return renderEmailLayout({
    storeName: input.storeName,
    title: `Reply to your support request ${input.ticketNumber}`,
    heading: "Reply to your support request",
    bodyHtml: input.body
      .split(/\n{2,}/)
      .map((p) => emailParagraph(escapeHtml(p).replace(/\n/g, "<br />")))
      .join(""),
    footerHtml: `Reference ${escapeHtml(input.ticketNumber)}: ${escapeHtml(getTopicLabel(input.topic))}${
      order ? `, order #${escapeHtml(order)}` : ""
    }.<br />Need anything else? ${emailLink(supportUrl, "Contact support")} and mention this reference.`,
  })
}

export async function listReplies(db: SqlRunner, ticketId: string): Promise<SupportReplyRow[]> {
  const res = await db.raw(
    `select ${REPLY_COLUMNS} from "support_ticket_reply"
     where "ticket_id" = ? and "deleted_at" is null
     order by "created_at" asc, "id" asc`,
    [ticketId]
  )
  return (res.rows || []) as unknown as SupportReplyRow[]
}

async function readReply(db: SqlRunner, replyId: string): Promise<SupportReplyRow | null> {
  const res = await db.raw(
    `select ${REPLY_COLUMNS} from "support_ticket_reply" where "id" = ? and "deleted_at" is null`,
    [replyId]
  )
  return ((res.rows || [])[0] as unknown as SupportReplyRow) ?? null
}

export interface SendReplyResult {
  reply: SupportReplyRow
  /** True when this call found an earlier request and did not send anything itself. */
  replayed: boolean
}

/**
 * Records the reply, then sends it. The unique (ticket_id, idempotency_key) row means a double
 * click or a network retry lands on the same reply and never sends a second email.
 */
export async function createAndSendReply(
  container: Pick<MedusaContainer, "resolve">,
  db: SqlRunner,
  input: {
    ticketId: string
    body: string
    idempotencyKey: string
    closeTicket?: boolean
    authorId?: string | null
    authorName?: string | null
  }
): Promise<SendReplyResult> {
  const id = `tktrep_${randomBytes(13).toString("hex")}`
  const inserted = await db.raw(
    `insert into "support_ticket_reply"
       ("id", "ticket_id", "body", "to_email", "author_id", "author_name", "idempotency_key", "status")
     select ?, t."id", ?, t."email", ?, ?, ?, 'pending'
     from "support_ticket" t
     where t."id" = ? and t."deleted_at" is null
     on conflict ("ticket_id", "idempotency_key") where "deleted_at" is null do nothing
     returning "id"`,
    [id, input.body, input.authorId ?? null, input.authorName ?? null, input.idempotencyKey, input.ticketId]
  )
  if (!inserted.rows?.length) {
    const existing = await db.raw(
      `select "id", "body" from "support_ticket_reply"
       where "ticket_id" = ? and "idempotency_key" = ? and "deleted_at" is null`,
      [input.ticketId, input.idempotencyKey]
    )
    const row = existing.rows?.[0]
    if (!row) throw new SupportTicketError(404, "Support ticket not found.")
    if (row.body !== input.body) {
      throw new SupportTicketError(409, "This reply was already submitted with different text. Reload and try again.")
    }
    const reply = await readReply(db, String(row.id))
    if (!reply) throw new SupportTicketError(404, "Reply not found.")
    return { reply, replayed: true }
  }
  return deliverReply(container, db, id, { closeTicket: input.closeTicket === true })
}

/**
 * Sends a stored reply after claiming it with a compare-and-set. `unknown` replies need
 * `confirmResend`, because the customer may already have the first copy.
 */
export async function deliverReply(
  container: Pick<MedusaContainer, "resolve">,
  db: SqlRunner,
  replyId: string,
  options: { closeTicket?: boolean; confirmResend?: boolean } = {}
): Promise<SendReplyResult> {
  const claimToken = randomBytes(12).toString("hex")
  const claimed = await db.raw(
    `update "support_ticket_reply" r
     set "status" = 'sending', "claim_token" = ?, "claimed_at" = now(), "updated_at" = now(),
         "attempts" = r."attempts" + 1, "last_error" = null
     from "support_ticket" t
     where r."id" = ? and r."deleted_at" is null and t."id" = r."ticket_id" and t."deleted_at" is null
       and (
         r."status" in ('pending', 'failed')
         or (? and (r."status" = 'unknown'
              or (r."status" = 'sending' and r."claimed_at" < now() - interval '${REPLY_SEND_LEASE_SECONDS} seconds')))
       )
     returning r."id", r."body", r."to_email", r."attempts", t."id" as "ticket_id", t."ticket_number", t."topic", t."order_number"`,
    [claimToken, replyId, options.confirmResend === true]
  )
  const row = claimed.rows?.[0]
  if (!row) {
    const current = await readReply(db, replyId)
    if (!current) throw new SupportTicketError(404, "Reply not found.")
    if (current.status === "unknown") {
      throw new SupportTicketError(
        409,
        "This reply may already have reached the customer. Confirm that you want to send it again."
      )
    }
    return { reply: current, replayed: true }
  }

  const storeName = process.env.STORE_NAME || "POD Store"
  const ticketNumber = String(row.ticket_number)
  let status: ReplyStatus = "sent"
  let lastError: string | null = null
  try {
    const notifications = container.resolve(Modules.NOTIFICATION)
    await withTimeout(
      notifications.createNotifications({
        to: String(row.to_email),
        channel: "email",
        template: "support-reply",
        resource_id: String(row.id),
        resource_type: "support_ticket_reply",
        // The operator retries from the ticket, so each attempt gets its own key.
        idempotency_key: `support-reply:${String(row.id)}:${Number(row.attempts)}`,
        data: {
          order_id: `${ticketNumber}-reply`,
          subject: `Re: ${getTopicLabel(String(row.topic))} (${ticketNumber}) - ${storeName}`,
          html: renderSupportReplyEmailHtml({
            storeName,
            storefrontUrl: resolveStoreUrl(),
            ticketNumber,
            topic: String(row.topic),
            orderNumber: row.order_number ? String(row.order_number) : null,
            body: String(row.body),
          }),
        },
      }),
      SEND_TIMEOUT_MS
    )
  } catch (err) {
    status = classifySendError(err)
    lastError = (errorMessage(err)).slice(0, 500)
  }

  // Only the process holding the claim may write the outcome.
  await db.raw(
    `update "support_ticket_reply"
     set "status" = ?, "last_error" = ?, "sent_at" = case when ? = 'sent' then now() else "sent_at" end,
         "claim_token" = null, "updated_at" = now()
     where "id" = ? and "claim_token" = ?`,
    [status, lastError, status, replyId, claimToken]
  )
  if (status === "sent") {
    await db.raw(
      `update "support_ticket"
       set "replied_at" = now(), "updated_at" = now(),
           "status" = case when ? then 'closed' when "status" = 'new' then 'open' else "status" end
       where "id" = ?`,
      [options.closeTicket === true, String(row.ticket_id)]
    )
  }
  const reply = await readReply(db, replyId)
  if (!reply) throw new SupportTicketError(404, "Reply not found.")
  return { reply, replayed: false }
}

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Sending the email timed out.")), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
