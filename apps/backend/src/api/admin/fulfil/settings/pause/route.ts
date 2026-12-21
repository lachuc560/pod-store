import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  isFulfilmentPaused,
  setFulfilmentPaused,
} from "../../../../../modules/fulfil/workflow"

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const state = await isFulfilmentPaused(req.scope, process.env)
  res.status(200).json({ pause: state })
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = (req.body || {}) as { paused?: unknown; reason?: unknown }
  if (typeof body.paused !== "boolean") {
    res.status(400).json({ error: "paused (boolean) is required." })
    return
  }

  const actorId =
    (req as { auth_context?: { actor_id?: string } }).auth_context?.actor_id || "admin"

  await setFulfilmentPaused(req.scope, {
    paused: body.paused,
    actor: `admin:${actorId}`,
    reason: typeof body.reason === "string" ? body.reason.trim().slice(0, 200) : undefined,
  })
  const state = await isFulfilmentPaused(req.scope, process.env)
  res.status(200).json({ pause: state })
}
