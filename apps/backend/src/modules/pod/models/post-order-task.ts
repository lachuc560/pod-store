import { model } from "@medusajs/framework/utils"

export const PostOrderTask = model.define("post_order_task", {
  id: model.id({ prefix: "potask" }).primaryKey(),
  order_id: model.text(),
  cart_id: model.text().nullable(),
  task: model.text(),
  status: model.text().default("pending"),
  attempts: model.number().default(0),
  payload: model.json().nullable(),
  last_error: model.text().nullable(),
  completed_at: model.dateTime().nullable(),
  claimed_at: model.dateTime().nullable(),
  claim_token: model.text().nullable(),
})

export default PostOrderTask
