import { model } from "@medusajs/framework/utils"

export const StorefrontEvent = model
  .define("pod_storefront_event", {
    id: model.id({ prefix: "sfevt" }).primaryKey(),
    event_name: model.text(),
    product_id: model.text().nullable(),
    product_handle: model.text().nullable(),
    session_hash: model.text(),
    path: model.text().nullable(),
    metadata: model.json().nullable(),
    is_bot: model.boolean().default(false),
    is_demo: model.boolean().default(false),
    occurred_at: model.dateTime(),
  })
  .indexes([
    { name: "IDX_pod_sfevt_name", on: ["event_name"] },
    { name: "IDX_pod_sfevt_product_id", on: ["product_id"] },
    { name: "IDX_pod_sfevt_product_handle", on: ["product_handle"] },
    { name: "IDX_pod_sfevt_session_hash", on: ["session_hash"] },
    { name: "IDX_pod_sfevt_occurred_at", on: ["occurred_at"] },
    { name: "IDX_pod_sfevt_is_demo", on: ["is_demo"] },
    {
      name: "IDX_pod_sfevt_name_product_occurred",
      on: ["event_name", "product_id", "occurred_at"],
    },
  ])

export default StorefrontEvent
