import { model } from "@medusajs/framework/utils"

export const Review = model
  .define("pod_review", {
    id: model.id({ prefix: "rev" }).primaryKey(),
    product_id: model.text(),
    product_handle: model.text(),
    order_id: model.text(),
    order_line_id: model.text().unique(),
    author_name: model.text(),
    author_email: model.text(),
    rating: model.number(),
    title: model.text(),
    body: model.text(),
    photos: model.json().default({ items: [] }),
    has_photos: model.boolean().default(false),
    verified: model.boolean().default(true),
    provenance: model.text().default("verified_order"),
    external_id: model.text().nullable(),
    source: model.text().nullable(),
    source_url: model.text().nullable(),
    order_ref: model.text().nullable(),
    reviewed_at: model.dateTime().nullable(),
    status: model.text().default("pending"),
    moderation_note: model.text().nullable(),
    moderated_at: model.dateTime().nullable(),
    is_demo: model.boolean().default(false),
  })
  .indexes([
    { name: "IDX_pod_review_product_id", on: ["product_id"] },
    { name: "IDX_pod_review_product_handle", on: ["product_handle"] },
    { name: "IDX_pod_review_order_id", on: ["order_id"] },
    { name: "IDX_pod_review_status", on: ["status"] },
    { name: "IDX_pod_review_is_demo", on: ["is_demo"] },
    { name: "IDX_pod_review_provenance", on: ["provenance"] },
    { name: "IDX_pod_review_rating", on: ["rating"] },
    { name: "IDX_pod_review_has_photos", on: ["has_photos"] },
  ])

export default Review
