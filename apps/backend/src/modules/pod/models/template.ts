import { model } from "@medusajs/framework/utils"

export const PodTemplate = model.define("pod_template", {
  id: model.id({ prefix: "podtpl" }).primaryKey(),
  handle: model.text().unique(),
  version: model.number().default(1),
  name: model.text(),
  product_type: model.text(),
  category_path: model.text(),
  print_area: model.json(),
  personaliser_config: model.json(),
  option_axes: model.json(),
  size_chart: model.json().nullable(),
  gallery: model.json().nullable(),
})

export default PodTemplate
