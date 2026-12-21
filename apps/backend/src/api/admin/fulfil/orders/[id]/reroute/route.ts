import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { rerouteOrderToSupplier } from "../../../../../../modules/fulfil/workflow"

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const orderId = String(req.params?.id || "").trim()
  const body = (req.body || {}) as {
    target_supplier_code?: unknown
    line_item_ids?: unknown
    reason?: unknown
  }

  const targetSupplierCode =
    typeof body.target_supplier_code === "string" ? body.target_supplier_code.trim() : ""
  if (!orderId || !targetSupplierCode) {
    res.status(400).json({ error: "order id and target_supplier_code are required." })
    return
  }

  const lineItemIds = Array.isArray(body.line_item_ids)
    ? body.line_item_ids.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    : undefined
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 200) : undefined

  try {
    const result = await rerouteOrderToSupplier(req.scope, {
      orderId,
      targetSupplierCode,
      lineItemIds,
      reason,
    })
    res.status(200).json({ result })
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : "Failed to re-route order.",
    })
  }
}
