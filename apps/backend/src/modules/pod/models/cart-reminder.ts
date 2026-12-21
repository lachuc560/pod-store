import { model } from "@medusajs/framework/utils"

/**
 * Marketing consent given at checkout for one cart, and the single reminder it allows.
 * status: pending | withdrawn | sending | sent | unknown | skipped | expired.
 * `sending` and `unknown` are never retried: a second reminder is worse than a lost one.
 */
export const PodCartReminder = model
  .define("pod_cart_reminder", {
    id: model.id({ prefix: "podrem" }).primaryKey(),
    cart_id: model.text().unique(),
    email: model.text(),
    consented_at: model.dateTime(),
    status: model.text().default("pending"),
    status_reason: model.text().nullable(),
    claimed_at: model.dateTime().nullable(),
    sent_at: model.dateTime().nullable(),
    recovered_at: model.dateTime().nullable(),
  })
  .indexes([
    { name: "IDX_pod_cart_reminder_status", on: ["status"] },
    { name: "IDX_pod_cart_reminder_email", on: ["email"] },
  ])

export default PodCartReminder
