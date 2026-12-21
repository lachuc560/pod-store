import { createHash, randomBytes } from "node:crypto"
import type { Context } from "@medusajs/framework/types"
import {
  InjectTransactionManager,
  MedusaContext,
  MedusaService,
} from "@medusajs/framework/utils"
import { isValidSubmissionKey } from "../../lib/upload-security"
import SupportTicket from "./models/support-ticket"
import SupportTicketReply from "./models/support-ticket-reply"

export class SupportTicketError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = "SupportTicketError"
    this.status = status
  }
}

function isUniqueConstraintError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false
  const e = err as { code?: string; message?: string; cause?: { code?: string } }
  if (e.code === "23505" || e.cause?.code === "23505") return true
  if (typeof e.message === "string" && /unique|duplicate key/i.test(e.message)) return true
  return false
}

export function computeSupportTicketPayloadFingerprint(
  data: NormalizedSupportTicketInput
): string {
  const canonical = JSON.stringify({
    topic: data.topic,
    order_number: data.order_number,
    product_handle: data.product_handle,
    product_title: data.product_title,
    email: data.email,
    message: data.message,
    photo_upload_id: data.photo_upload_id,
    submission_key: data.submission_key,
  })
  return createHash("sha256").update(canonical).digest("hex")
}

export const SUPPORT_TOPICS = [
  { value: "order-status", label: "Order status or tracking" },
  { value: "damaged-item", label: "Damaged, misprinted, or wrong item" },
  { value: "personalisation", label: "Personalization question or change" },
  { value: "shipping", label: "Shipping and delivery" },
  { value: "returns", label: "Returns, reprints, or refunds" },
  { value: "report-design", label: "Report this design" },
  { value: "other", label: "Other question" },
] as const

export type SupportTopicValue = (typeof SUPPORT_TOPICS)[number]["value"]
export type SupportTicketStatus = "new" | "open" | "closed"

const ALLOWED_TOPICS = new Set<string>(SUPPORT_TOPICS.map((t) => t.value))
const ALLOWED_STATUSES = new Set<string>(["new", "open", "closed"])
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const ORDER_NUMBER_RE = /^#?[a-zA-Z0-9_-]{1,64}$/
const HANDLE_RE = /^[a-z0-9][a-z0-9-]{0,120}$/i
const OPAQUE_UPLOAD_ID_RE = /^[a-zA-Z0-9_-]{8,100}$/
const IDEMPOTENCY_KEY_RE = /^[a-zA-Z0-9_.:-]{8,128}$/

export interface NormalizedSupportTicketInput {
  topic: SupportTopicValue
  order_number: string | null
  product_handle: string | null
  product_title: string | null
  email: string
  message: string
  photo_upload_id: string | null
  submission_key: string | null
  idempotency_key: string | null
}

function isOpaqueUploadId(raw: string): boolean {
  if (!raw || raw.includes("/") || raw.includes(":") || raw.includes("?") || raw.includes(".")) {
    return false
  }
  return OPAQUE_UPLOAD_ID_RE.test(raw)
}

export function validateAndNormalizeSupportTicket(
  raw: unknown,
  headerIdempotencyKey?: string | null
):
  | { ok: true; data: NormalizedSupportTicketInput }
  | { ok: false; error: string; field_errors?: Record<string, string> } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Support request must be a JSON object." }
  }

  const obj = raw as Record<string, unknown>
  const fieldErrors: Record<string, string> = {}

  const topic = typeof obj.topic === "string" ? obj.topic.trim().toLowerCase() : ""
  if (!ALLOWED_TOPICS.has(topic)) {
    fieldErrors.topic = "Choose a topic for your request."
  }

  const email = typeof obj.email === "string" ? obj.email.trim().toLowerCase() : ""
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    fieldErrors.email = "Enter a valid email address so we can reply."
  }

  const message = typeof obj.message === "string" ? obj.message.trim() : ""
  if (message.length < 10) {
    fieldErrors.message = "Tell us a bit more (at least 10 characters)."
  } else if (message.length > 3000) {
    fieldErrors.message = "Message must be 3,000 characters or fewer."
  }

  let orderNumber: string | null = null
  if (
    obj.order_number !== undefined &&
    obj.order_number !== null &&
    String(obj.order_number).trim() !== ""
  ) {
    const rawOrder = String(obj.order_number).trim()
    if (!ORDER_NUMBER_RE.test(rawOrder)) {
      fieldErrors.order_number = "Enter a valid order number (letters, numbers, or #)."
    } else {
      orderNumber = rawOrder
    }
  }

  let productHandle: string | null = null
  if (
    obj.product_handle !== undefined &&
    obj.product_handle !== null &&
    String(obj.product_handle).trim() !== ""
  ) {
    const rawHandle = String(obj.product_handle).trim()
    if (!HANDLE_RE.test(rawHandle)) {
      fieldErrors.product_handle = "Invalid product reference."
    } else {
      productHandle = rawHandle
    }
  }

  let productTitle: string | null = null
  if (typeof obj.product_title === "string" && obj.product_title.trim()) {
    productTitle = obj.product_title.trim().replace(/\s+/g, " ").slice(0, 140)
  }

  // Reject URL-based photo_url strictly (Item 6); accept opaque photo_upload_id only
  if (obj.photo_url !== undefined && obj.photo_url !== null && String(obj.photo_url).trim() !== "") {
    fieldErrors.photo_upload_id = "Photo attachments must use an opaque upload ID, not a URL."
  }

  let photoUploadId: string | null = null
  if (
    obj.photo_upload_id !== undefined &&
    obj.photo_upload_id !== null &&
    String(obj.photo_upload_id).trim() !== ""
  ) {
    const rawUploadId = String(obj.photo_upload_id).trim()
    if (!isOpaqueUploadId(rawUploadId)) {
      fieldErrors.photo_upload_id = "Photo attachments must use an opaque upload ID, not a URL."
    } else {
      photoUploadId = rawUploadId
    }
  }

  let submissionKey: string | null = null
  if (
    obj.submission_key !== undefined &&
    obj.submission_key !== null &&
    String(obj.submission_key).trim() !== ""
  ) {
    const rawSub = String(obj.submission_key).trim()
    if (!isValidSubmissionKey(rawSub)) {
      fieldErrors.submission_key = "Invalid support submission key."
    } else {
      submissionKey = rawSub
    }
  }

  if (photoUploadId && !submissionKey) {
    fieldErrors.submission_key = "A submission key is required when attaching an uploaded photo."
  }

  let idempotencyKey: string | null = null
  const rawIdem =
    (typeof headerIdempotencyKey === "string" && headerIdempotencyKey.trim()) ||
    (typeof obj.idempotency_key === "string" && obj.idempotency_key.trim()) ||
    ""
  if (rawIdem) {
    if (!IDEMPOTENCY_KEY_RE.test(rawIdem)) {
      fieldErrors.idempotency_key = "Invalid idempotency key format."
    } else {
      idempotencyKey = rawIdem
    }
  }

  if (Object.keys(fieldErrors).length > 0) {
    return {
      ok: false,
      error: Object.values(fieldErrors)[0] || "Please check the highlighted fields.",
      field_errors: fieldErrors,
    }
  }

  return {
    ok: true,
    data: {
      topic: topic as SupportTopicValue,
      order_number: orderNumber,
      product_handle: productHandle,
      product_title: productTitle,
      email,
      message,
      photo_upload_id: photoUploadId,
      submission_key: submissionKey,
      idempotency_key: idempotencyKey,
    },
  }
}

export function validateAdminTicketUpdate(raw: unknown):
  | { ok: true; status?: SupportTicketStatus; reply_note?: string | null }
  | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Update payload must be a JSON object." }
  }
  const obj = raw as Record<string, unknown>
  let status: SupportTicketStatus | undefined
  if (obj.status !== undefined) {
    const s = typeof obj.status === "string" ? obj.status.trim().toLowerCase() : ""
    if (!ALLOWED_STATUSES.has(s)) {
      return { ok: false, error: 'Status must be "new", "open", or "closed".' }
    }
    status = s as SupportTicketStatus
  }

  let replyNote: string | null | undefined
  if (obj.reply_note !== undefined) {
    if (obj.reply_note === null) {
      replyNote = null
    } else if (typeof obj.reply_note === "string") {
      const trimmed = obj.reply_note.trim()
      if (trimmed.length > 4000) {
        return { ok: false, error: "Reply note must be 4,000 characters or fewer." }
      }
      replyNote = trimmed || null
    } else {
      return { ok: false, error: "Reply note must be text." }
    }
  }

  if (status === undefined && replyNote === undefined) {
    return { ok: false, error: "Provide status or reply_note to update." }
  }

  return { ok: true, status, reply_note: replyNote }
}

export function generateTicketNumber(): string {
  return `SUP-${randomBytes(3).toString("hex").toUpperCase()}`
}

export function getTopicLabel(topic: string): string {
  return SUPPORT_TOPICS.find((t) => t.value === topic)?.label || topic
}

export interface SupportTicketSummary {
  id: string
  ticket_number: string
  topic: string
  order_number: string | null
  product_handle: string | null
  product_title: string | null
  email: string
  message: string
  photo_url: string | null
  photo_upload_id: string | null
  idempotency_key: string | null
  payload_fingerprint: string | null
  email_sent: boolean
  status: string
  reply_note: string | null
  replied_at: Date | string | null
  created_at?: Date | string
}

class SupportModuleService extends MedusaService({
  SupportTicket,
  SupportTicketReply,
}) {
  /**
   * Atomically creates a support ticket AND binds its uploaded attachment (`pod_upload`
   * `status = 'ready' -> 'attached'`) inside a single database transaction (Items 4 & 17 / N03, N06).
   *
   * Idempotency keys are scoped by `(email, idempotency_key)` with a SHA-256 `payload_fingerprint`:
   * - Same email + key + identical fingerprint -> replays existing ticket (`replayed: true`).
   * - Same email + key + different fingerprint -> throws `SupportTicketError(409, ...)`.
   * - If photo attachment binding fails -> throws `SupportTicketError` and rolls back ticket creation.
   */
  @InjectTransactionManager()
  async createSupportTicketAtomic(
    input: {
      data: NormalizedSupportTicketInput
      ticket_number?: string
      now?: Date
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ ticket: SupportTicketSummary; replayed: boolean }> {
    const data = input.data
    const now = input.now ?? new Date()
    const fingerprint = computeSupportTicketPayloadFingerprint(data)
    const txManager = sharedContext.transactionManager as
      | {
          getConnection?: () => {
            execute: (sql: string, params?: unknown[]) => Promise<Array<Record<string, unknown>>>
          }
        }
      | undefined

    // 1. Check scoped (email, idempotency_key) before inserting
    if (data.idempotency_key) {
      const existingRows = await this.listSupportTickets(
        { email: data.email, idempotency_key: data.idempotency_key },
        { take: 1 },
        sharedContext
      )
      const existing = existingRows[0] as unknown as SupportTicketSummary | undefined
      if (existing) {
        if (existing.payload_fingerprint && existing.payload_fingerprint !== fingerprint) {
          throw new SupportTicketError(
            409,
            "This idempotency key was already used with different request details. Please submit a new request."
          )
        }
        return { ticket: existing, replayed: true }
      }
    }

    const photoUrl = data.photo_upload_id
      ? `/api/uploads/${encodeURIComponent(data.photo_upload_id)}`
      : null
    const ticketNumber = input.ticket_number || generateTicketNumber()

    // 2. Insert support ticket inside transaction
    let created: SupportTicketSummary
    try {
      const createdRow = await this.createSupportTickets(
        {
          ticket_number: ticketNumber,
          topic: data.topic,
          order_number: data.order_number,
          product_handle: data.product_handle,
          product_title: data.product_title,
          email: data.email,
          message: data.message,
          photo_url: photoUrl,
          photo_upload_id: data.photo_upload_id,
          idempotency_key: data.idempotency_key,
          payload_fingerprint: fingerprint,
          email_sent: false,
          status: "new",
          reply_note: null,
          replied_at: null,
        },
        sharedContext
      )
      created = (Array.isArray(createdRow) ? createdRow[0] : createdRow) as unknown as SupportTicketSummary
    } catch (err) {
      if (data.idempotency_key && isUniqueConstraintError(err)) {
        const existingRows = await this.listSupportTickets(
          { email: data.email, idempotency_key: data.idempotency_key },
          { take: 1 }
        )
        const existing = existingRows[0] as unknown as SupportTicketSummary | undefined
        if (existing) {
          if (existing.payload_fingerprint && existing.payload_fingerprint !== fingerprint) {
            throw new SupportTicketError(
              409,
              "This idempotency key was already used with different request details. Please submit a new request."
            )
          }
          return { ticket: existing, replayed: true }
        }
      }
      throw err
    }

    // 3. Atomically bind the support upload (`status = 'ready' -> 'attached'`) INSIDE the SAME transaction.
    //    Any failure throws and rolls back the support_ticket insert.
    if (data.photo_upload_id) {
      if (!txManager || typeof txManager.getConnection !== "function") {
        throw new SupportTicketError(
          500,
          "Could not attach your uploaded photo right now. Your support request was not submitted; please retry."
        )
      }
      const conn = txManager.getConnection()
      const bound = await conn.execute(
        `update "pod_upload"
         set "status" = 'attached',
             "attached_entity_type" = 'support_ticket',
             "attached_entity_id" = ?,
             "updated_at" = ?
         where "id" = ?
           and "status" = 'ready'
           and "purpose" = 'support'
           and "owner_key" = ?
           and "attached_cart_id" is null
           and "attached_order_id" is null
           and "attached_entity_id" is null
           and "deleted_at" is null
         returning "id"`,
        [created.id, now, data.photo_upload_id, data.submission_key]
      )
      if (!Array.isArray(bound) || bound.length === 0) {
        const rows = await conn.execute(
          `select "id", "purpose", "owner_key", "status", "attached_cart_id", "attached_order_id", "attached_entity_id"
           from "pod_upload"
           where "id" = ? and "deleted_at" is null
           limit 1`,
          [data.photo_upload_id]
        )
        const upl = rows?.[0]
        if (!upl) {
          throw new SupportTicketError(
            400,
            "Attached photo upload was not found. Your support request was not submitted; please upload your photo again and retry."
          )
        }
        if (String(upl.purpose || "") !== "support") {
          throw new SupportTicketError(
            403,
            "This upload cannot be attached to a support ticket. Your support request was not submitted."
          )
        }
        if (!upl.owner_key || String(upl.owner_key) !== data.submission_key) {
          throw new SupportTicketError(
            403,
            "This upload does not belong to your support submission. Your support request was not submitted."
          )
        }
        if (String(upl.status || "") === "deleting") {
          throw new SupportTicketError(
            409,
            "Your uploaded photo expired before submission. Your support request was not submitted; please upload your photo again and retry."
          )
        }
        throw new SupportTicketError(
          409,
          "This upload has already been attached. Your support request was not submitted; please upload a new photo and retry."
        )
      }
    }

    return { ticket: created, replayed: false }
  }
}

export default SupportModuleService
