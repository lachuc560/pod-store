import { model } from "@medusajs/framework/utils"

export const ProductOrderCounter = model
  .define("pod_product_order_counter", {
    id: model.id({ prefix: "poc" }).primaryKey(),
    product_id: model.text(),
    product_handle: model.text(),
    orders_30d: model.number().default(0),
    is_demo: model.boolean().default(false),
    recorded_at: model.dateTime(),
  })
  .indexes([
    { name: "IDX_pod_poc_product_id", on: ["product_id"] },
    { name: "IDX_pod_poc_is_demo", on: ["is_demo"] },
    { name: "IDX_pod_poc_recorded_at", on: ["recorded_at"] },
  ])

export default ProductOrderCounter
