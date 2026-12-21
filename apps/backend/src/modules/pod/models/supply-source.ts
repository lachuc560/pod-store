import { model } from "@medusajs/framework/utils"

export const PodSupplySource = model
  .define("pod_supply_source", {
    id: model.id({ prefix: "podsrc" }).primaryKey(),
    template_handle: model.text().index("IDX_pod_supply_source_template_handle"),
    variant_option_values: model.json(),
    variant_key: model.text().index("IDX_pod_supply_source_variant_key"),
    supplier_code: model.text().index("IDX_pod_supply_source_supplier_code"),
    supplier_sku: model.text(),
    cost_minor: model.number(),
    currency: model.text().default("USD"),
    production_days_min: model.number(),
    production_days_max: model.number(),
    ship_from_country: model.text(),
    destination_countries: model.json(),
    priority: model.number().default(1),
    active: model.boolean().default(true),
    placeholder: model.boolean().default(false),
  })
  .indexes([
    {
      name: "IDX_pod_supply_source_identity_unique",
      on: ["supplier_code", "template_handle", "variant_key", "ship_from_country"],
      unique: true,
    },
  ])

export default PodSupplySource
