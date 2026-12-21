import { model } from "@medusajs/framework/utils"

export const PodUpload = model
  .define("pod_upload", {
    id: model.id({ prefix: "podupl" }).primaryKey(),
    storage_key: model.text().unique(),
    byte_size: model.number(),
    width: model.number(),
    height: model.number(),
    content_type: model.text(),
    owner_token: model.text(),
    status: model.enum(["ready", "attached", "deleting"]).default("ready"),
    purpose: model.text().default("personalisation"),
    owner_key: model.text().nullable(),
    attached_cart_id: model.text().nullable(),
    attached_order_id: model.text().nullable(),
    attached_entity_type: model.text().nullable(),
    attached_entity_id: model.text().nullable(),
  })
  .indexes([
    { name: "IDX_pod_upload_purpose_owner_key", on: ["purpose", "owner_key"] },
    { name: "IDX_pod_upload_attached_entity", on: ["attached_entity_type", "attached_entity_id"] },
    { name: "IDX_pod_upload_status_created_at", on: ["status", "created_at"] },
  ])

export default PodUpload
