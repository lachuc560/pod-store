import { model } from "@medusajs/framework/utils"

export const FulfilOrderState = model.define("fulfil_order_state", {
  id: model.id({ prefix: "flord" }).primaryKey(),
  order_id: model.text().unique(),
  order_number: model.text().nullable(),
  customer_email: model.text().nullable(),
  destination_country: model.text().nullable(),
  status: model.text().default("new"),
  attention_reason: model.text().nullable(),
  manual_review: model.boolean().default(false),
  manual_review_reasons: model.json().nullable(),
  review_approved_by: model.text().nullable(),
  review_approved_at: model.dateTime().nullable(),
  currency: model.text().default("USD"),
  revenue_minor: model.number().default(0),
  cost_minor: model.number().default(0),
  cost_currency: model.text().nullable(),
  margin_minor: model.number().nullable(),
  margin_unavailable_reason: model.text().nullable(),
  cost_is_estimate: model.boolean().default(true),
  scheduled_submit_after: model.dateTime().nullable(),
  cancel_requested_at: model.dateTime().nullable(),
  cancel_requested_by: model.text().nullable(),
  cancelled_at: model.dateTime().nullable(),
  cancel_reason: model.text().nullable(),
  claim_token: model.text().nullable(),
  claimed_at: model.dateTime().nullable(),
  last_synced_at: model.dateTime().nullable(),
}).indexes([{ name: "IDX_fulfil_order_state_status", on: ["status"] }])

export default FulfilOrderState
