import { model } from "@medusajs/framework/utils"

export const PodSupplier = model.define("pod_supplier", {
  id: model.id({ prefix: "podsup" }).primaryKey(),
  code: model.text().unique(),
  name: model.text(),
  adapter_key: model.text(),
  mode: model.enum(["dry-run", "manual", "live"]).default("dry-run"),
  active: model.boolean().default(true),
  ship_from_countries: model.json(),
  submissions_paused: model.boolean().default(false),
  consecutive_poll_failures: model.number().default(0),
  supplier_unreachable: model.boolean().default(false),
  last_poll_error: model.text().nullable(),
  last_poll_error_at: model.dateTime().nullable(),
})

export default PodSupplier
