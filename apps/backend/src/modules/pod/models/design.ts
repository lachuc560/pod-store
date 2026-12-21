import { model } from "@medusajs/framework/utils"

export const PodDesign = model.define("pod_design", {
  id: model.id({ prefix: "poddes" }).primaryKey(),
  uid: model.text().unique(),
  title: model.text(),
  pitch: model.text(),
  tags: model.json(),
  art_image_paths: model.json(),
  sample_values: model.json().nullable(),
  overrides: model.json().nullable(),
  print_art: model.json().nullable(),
  print_mode: model.enum(["art-and-text", "text-only"]).default("art-and-text"),
  status: model.enum(["draft", "ready"]).default("draft"),
  demo: model.boolean().default(false),
  source: model.enum(["repo_seed", "admin", "bulk_import"]).default("repo_seed"),
  price_override: model.number().nullable(),
  compare_at_price_override: model.number().nullable(),
  external_ref: model.text().nullable(),
})

export default PodDesign
