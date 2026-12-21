import { model } from "@medusajs/framework/utils"

export const PersonalisationSnapshot = model.define("personalisation_snapshot", {
  id: model.id({ prefix: "podsnap" }).primaryKey(),
  template_handle: model.text(),
  template_version: model.number(),
  config_fingerprint: model.text(),
  variant_id: model.text(),
  resolved_config: model.json(),
  canonical_answers: model.json(),
  selected_supply_source: model.json().nullable(),
  font_hashes: model.json().nullable(),
  low_resolution: model.boolean().default(false),
})

export default PersonalisationSnapshot
