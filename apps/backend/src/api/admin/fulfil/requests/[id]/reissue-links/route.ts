import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { reissueRequestAssetLinks } from "../../../../../../modules/fulfil/workflow"

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const requestId = String(req.params?.id || "").trim()
  if (!requestId) {
    res.status(400).json({ error: "Request id is required." })
    return
  }

  const actorId =
    (req as { auth_context?: { actor_id?: string } }).auth_context?.actor_id || "admin"

  try {
    const result = await reissueRequestAssetLinks(req.scope, {
      requestId,
      actor: `admin:${actorId}`,
    })
    res.status(200).json({ result })
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : "Failed to re-issue asset links.",
    })
  }
}
