import { model } from "@medusajs/framework/utils"

export const ReviewHelpfulVote = model
  .define("pod_review_helpful_vote", {
    id: model.id({ prefix: "rhv" }).primaryKey(),
    review_id: model.text(),
    voter_hash: model.text(),
    is_demo: model.boolean().default(false),
  })
  .indexes([
    { name: "IDX_pod_review_helpful_vote_review_id", on: ["review_id"] },
    { name: "IDX_pod_review_helpful_vote_is_demo", on: ["is_demo"] },
    {
      name: "IDX_pod_review_helpful_vote_unique",
      on: ["review_id", "voter_hash"],
      unique: true,
    },
  ])

export default ReviewHelpfulVote
