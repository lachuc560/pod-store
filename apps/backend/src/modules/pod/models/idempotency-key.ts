import { model } from "@medusajs/framework/utils"

export const PodIdempotencyKey = model.define("pod_idempotency_key", {
  id: model.id({ prefix: "podidp" }).primaryKey(),
  scope: model.text(),
  idempotency_key: model.text(),
  composite_key: model.text().unique(),
  request_hash: model.text(),
  status_code: model.number(),
  response_body: model.json(),
})

export default PodIdempotencyKey
