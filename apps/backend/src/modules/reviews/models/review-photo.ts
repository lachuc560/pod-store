import { model } from "@medusajs/framework/utils"

export const ReviewPhoto = model
  .define("pod_review_photo", {
    id: model.id({ prefix: "rph" }).primaryKey(),
    review_id: model.text(),
    product_id: model.text(),
    url: model.text(),
    is_demo: model.boolean().default(false),
  })
  .indexes([
    { name: "IDX_pod_review_photo_review_id", on: ["review_id"] },
    { name: "IDX_pod_review_photo_product_id", on: ["product_id"] },
    { name: "IDX_pod_review_photo_is_demo", on: ["is_demo"] },
  ])

export default ReviewPhoto
