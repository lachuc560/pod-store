import { model } from "@medusajs/framework/utils"

export const ReviewInvite = model
  .define("pod_review_invite", {
    id: model.id({ prefix: "revinv" }).primaryKey(),
    order_id: model.text(),
    order_line_id: model.text().unique(),
    product_id: model.text(),
    product_handle: model.text(),
    product_title: model.text(),
    customer_email: model.text(),
    customer_name: model.text().nullable(),
    token_hash: model.text().unique(),
    expires_at: model.dateTime(),
    sent_at: model.dateTime().nullable(),
    used_at: model.dateTime().nullable(),
  })
  .indexes([
    { name: "IDX_pod_review_invite_order_id", on: ["order_id"] },
  ])

export default ReviewInvite
