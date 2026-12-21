import { model } from "@medusajs/framework/utils"

export const PodWebhookEvent = model.define("pod_webhook_event", {
  id: model.id({ prefix: "podwhk" }).primaryKey(),
  provider: model.text(),
  event_id: model.text(),
  event_type: model.text(),
  dedupe_key: model.text().unique(),
  payload_hash: model.text(),
  processed_at: model.dateTime(),
})

export default PodWebhookEvent
