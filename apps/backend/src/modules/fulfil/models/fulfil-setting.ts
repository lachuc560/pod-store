import { model } from "@medusajs/framework/utils"

export const FulfilSetting = model.define("fulfil_setting", {
  id: model.id({ prefix: "flset" }).primaryKey(),
  key: model.text().unique(),
  value: model.text(),
  updated_by: model.text().nullable(),
  reason: model.text().nullable(),
})

export default FulfilSetting
