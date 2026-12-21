import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { confirmManualRequestUpload } from "../../../../../../modules/fulfil/workflow"

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const requestId = String(req.params?.id || "").trim()
  if (!requestId) {
    res.status(400).json({ error: "Request id is required." })
    return
  }

  const body = (req.body || {}) as { reason?: unknown }
  const actorId =
    (req as { auth_context?: { actor_id?: string } }).auth_context?.actor_id || "admin"

  try {
    const result = await confirmManualRequestUpload(req.scope, {
      requestId,
      actor: `admin:${actorId}`,
      reason: typeof body.reason === "string" ? body.reason.trim().slice(0, 200) : undefined,
    })
    res.status(200).json({ result })
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : "Failed to confirm manual upload.",
    })
  }
}
