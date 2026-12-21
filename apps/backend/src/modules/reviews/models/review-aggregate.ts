import { model } from "@medusajs/framework/utils"

export const ReviewAggregate = model
  .define("pod_review_aggregate", {
    id: model.id({ prefix: "ragg" }).primaryKey(),
    scope_key: model.text().unique(),
    product_id: model.text().nullable(),
    product_handle: model.text().nullable(),
    product_type: model.text().nullable(),
    template_name: model.text().nullable(),
    verified_count: model.number().default(0),
    verified_rating_sum: model.number().default(0),
    verified_s1: model.number().default(0),
    verified_s2: model.number().default(0),
    verified_s3: model.number().default(0),
    verified_s4: model.number().default(0),
    verified_s5: model.number().default(0),
    real_count: model.number().default(0),
    real_rating_sum: model.number().default(0),
    real_s1: model.number().default(0),
    real_s2: model.number().default(0),
    real_s3: model.number().default(0),
    real_s4: model.number().default(0),
    real_s5: model.number().default(0),
    demo_count: model.number().default(0),
    demo_rating_sum: model.number().default(0),
    demo_s1: model.number().default(0),
    demo_s2: model.number().default(0),
    demo_s3: model.number().default(0),
    demo_s4: model.number().default(0),
    demo_s5: model.number().default(0),
  })
  .indexes([
    { name: "IDX_pod_review_agg_product_id", on: ["product_id"] },
    { name: "IDX_pod_review_agg_product_handle", on: ["product_handle"] },
  ])

export default ReviewAggregate
