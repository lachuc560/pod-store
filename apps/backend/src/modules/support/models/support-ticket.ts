import { model } from "@medusajs/framework/utils"

export const SupportTicket = model
  .define("support_ticket", {
    id: model.id({ prefix: "tkt" }).primaryKey(),
    ticket_number: model.text().unique(),
    topic: model.text(),
    order_number: model.text().nullable(),
    product_handle: model.text().nullable(),
    product_title: model.text().nullable(),
    email: model.text(),
    message: model.text(),
    photo_url: model.text().nullable(),
    photo_upload_id: model.text().nullable(),
    idempotency_key: model.text().nullable(),
    payload_fingerprint: model.text().nullable(),
    email_sent: model.boolean().default(false),
    status: model.enum(["new", "open", "closed"]).default("new"),
    reply_note: model.text().nullable(),
    replied_at: model.dateTime().nullable(),
  })
  .indexes([
    { name: "IDX_support_ticket_status", on: ["status"] },
    { name: "IDX_support_ticket_email", on: ["email"] },
    { name: "IDX_support_ticket_topic", on: ["topic"] },
  ])

export default SupportTicket
