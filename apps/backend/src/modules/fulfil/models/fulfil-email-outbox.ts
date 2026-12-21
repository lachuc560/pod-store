import { model } from "@medusajs/framework/utils"

export const FulfilEmailOutbox = model
  .define("fulfil_email_outbox", {
    id: model.id({ prefix: "flmail" }).primaryKey(),
    request_id: model.text().index("IDX_fulfil_email_outbox_request"),
    order_id: model.text().index("IDX_fulfil_email_outbox_order"),
    tracking_number: model.text(),
    customer_email: model.text(),
    payload_json: model.json(),
    status: model.text().default("pending"),
    claim_token: model.text().nullable(),
    claimed_at: model.dateTime().nullable(),
    attempts: model.number().default(0),
    max_attempts: model.number().default(5),
    next_attempt_at: model.dateTime().nullable(),
    sent_at: model.dateTime().nullable(),
    last_error: model.text().nullable(),
  })
  .indexes([
    { name: "IDX_fulfil_email_outbox_status", on: ["status"] },
    {
      name: "IDX_fulfil_email_outbox_req_tracking_unique",
      on: ["request_id", "tracking_number"],
      unique: true,
    },
  ])

export default FulfilEmailOutbox
