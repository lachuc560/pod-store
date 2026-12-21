import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { adminActor, adminSql, sqlRows } from "../../../../../lib/admin-request"

/** Puts a failed order task back in the queue. The one-minute worker runs it. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const id = String((req.body as { id?: unknown } | undefined)?.id || "").trim()
  const db = adminSql(req)
  const [row] = await sqlRows<{ id: string; order_id: string; task: string }>(
    db,
    `update "post_order_task"
     set "status" = 'pending', "attempts" = 0, "claim_token" = null, "claimed_at" = null, "updated_at" = now()
     where "id" = ? and "status" = 'failed' and "deleted_at" is null
     returning "id", "order_id", "task"`,
    [id]
  )
  if (!row) {
    res.status(409).json({ error: "This task is no longer failed. Reload the list." })
    return
  }
  const actor = await adminActor(req, db)
  req.scope
    .resolve(ContainerRegistrationKeys.LOGGER)
    .info(`[admin] ${actor.id} requeued ${row.task} for ${row.order_id}`)
  res.status(200).json({ queued: true })
}
