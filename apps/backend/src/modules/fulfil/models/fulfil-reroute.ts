import { model } from "@medusajs/framework/utils"

export const FulfilReroute = model
  .define("fulfil_reroute", {
    id: model.id({ prefix: "flrrt" }).primaryKey(),
    order_id: model.text().index("IDX_fulfil_reroute_order_id"),
    status: model.text().default("planned"),
    target_supplier_code: model.text(),
    actor: model.text(),
    reason: model.text().nullable(),
    line_item_ids: model.json(),
    old_request_ids: model.json(),
    new_request_ids: model.json().nullable(),
    steps: model.json(),
    error_message: model.text().nullable(),
    completed_at: model.dateTime().nullable(),
  })
  .indexes([{ name: "IDX_fulfil_reroute_status", on: ["status"] }])

export default FulfilReroute
