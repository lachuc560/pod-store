import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { approveFulfilmentReview } from "../../../../../../modules/fulfil/workflow"

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const orderId = String(req.params?.id || "").trim()
  if (!orderId) {
    res.status(400).json({ error: "Order id is required." })
    return
  }

  const body = (req.body || {}) as {
    request_id?: unknown
    line_id?: unknown
    reason?: unknown
  }
  const actorId =
    (req as { auth_context?: { actor_id?: string } }).auth_context?.actor_id || "admin"

  try {
    const result = await approveFulfilmentReview(req.scope, {
      orderId,
      requestId: typeof body.request_id === "string" ? body.request_id.trim() : undefined,
      lineId: typeof body.line_id === "string" ? body.line_id.trim() : undefined,
      actor: `admin:${actorId}`,
      reason: typeof body.reason === "string" ? body.reason.trim().slice(0, 200) : undefined,
    })
    res.status(200).json({ result })
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : "Failed to approve manual review.",
    })
  }
}
