import { model } from "@medusajs/framework/utils"

export const FulfilAuditLog = model
  .define("fulfil_audit_log", {
    id: model.id({ prefix: "flaud" }).primaryKey(),
    order_id: model.text().index("IDX_fulfil_audit_order"),
    request_id: model.text().nullable(),
    action: model.text(),
    actor: model.text(),
    from_state: model.text().nullable(),
    to_state: model.text().nullable(),
    reason: model.text().nullable(),
    supplier_reference: model.text().nullable(),
    generation: model.number().nullable(),
    affected_lines: model.json().nullable(),
    metadata: model.json().nullable(),
  })
  .indexes([
    { name: "IDX_fulfil_audit_action", on: ["action"] },
    { name: "IDX_fulfil_audit_request", on: ["request_id"] },
  ])

export default FulfilAuditLog
