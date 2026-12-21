import { model } from "@medusajs/framework/utils"

export const ReviewTopic = model
  .define("pod_review_topic", {
    id: model.id({ prefix: "rtop" }).primaryKey(),
    review_id: model.text(),
    topic: model.text(),
  })
  .indexes([
    {
      name: "IDX_pod_review_topic_unique",
      on: ["review_id", "topic"],
      unique: true,
    },
    {
      name: "IDX_pod_review_topic_topic_review",
      on: ["topic", "review_id"],
    },
    {
      name: "IDX_pod_review_topic_review_id",
      on: ["review_id"],
    },
  ])

export default ReviewTopic
