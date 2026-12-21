import { model } from "@medusajs/framework/utils"

/** One row per reply an operator sends. History is append-only; a failed send keeps its row. */
export const SupportTicketReply = model
  .define("support_ticket_reply", {
    id: model.id({ prefix: "tktrep" }).primaryKey(),
    ticket_id: model.text(),
    body: model.text(),
    to_email: model.text(),
    author_id: model.text().nullable(),
    author_name: model.text().nullable(),
    idempotency_key: model.text(),
    status: model.enum(["pending", "sending", "sent", "failed", "unknown"]).default("pending"),
    attempts: model.number().default(0),
    claim_token: model.text().nullable(),
    claimed_at: model.dateTime().nullable(),
    sent_at: model.dateTime().nullable(),
    last_error: model.text().nullable(),
  })
  .indexes([
    { name: "IDX_support_ticket_reply_ticket", on: ["ticket_id"] },
    {
      name: "IDX_support_ticket_reply_ticket_key_unique",
      on: ["ticket_id", "idempotency_key"],
      unique: true,
    },
  ])

export default SupportTicketReply
