import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { retryOrderFulfilment } from "../../../../../../modules/fulfil/workflow"

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const orderId = String(req.params?.id || "").trim()
  if (!orderId) {
    res.status(400).json({ error: "Order id is required." })
    return
  }

  try {
    const result = await retryOrderFulfilment(req.scope, orderId)
    res.status(200).json({ result })
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : "Failed to retry fulfilment.",
    })
  }
}
