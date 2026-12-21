import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { adminSql } from "../../../lib/admin-request"
import { loadAttention } from "../../../modules/analytics/attention"
import { loadDashboard, parseDashboardParams } from "../../../modules/analytics/dashboard"
import { isFulfilmentPaused } from "../../../modules/fulfil/workflow"

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const db = adminSql(req)
  const [dashboard, attention, pause] = await Promise.all([
    loadDashboard(db, parseDashboardParams(req.query)),
    loadAttention(db),
    isFulfilmentPaused(req.scope, process.env),
  ])
  res.setHeader("Cache-Control", "no-store")
  res.status(200).json({
    ...dashboard,
    attention,
    fulfilment_paused: pause.paused,
    generated_at: new Date().toISOString(),
  })
}
