import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ANALYTICS_MODULE } from "../../../../modules/analytics"
import type AnalyticsModuleService from "../../../../modules/analytics/service"
import { validateAnalyticsEventInput } from "../../../../modules/analytics/validation"

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = (req.body ?? {}) as Record<string, unknown>
  const validation = validateAnalyticsEventInput(body)
  if (!validation.ok) {
    res.status(400).json({ error: validation.error })
    return
  }

  const rawHeaderSession = req.headers["x-pod-session"]
  const sessionId = (
    (typeof rawHeaderSession === "string" ? rawHeaderSession : "") ||
    (typeof body.session_id === "string" ? body.session_id : "")
  ).trim()

  if (!sessionId || sessionId.length < 8 || sessionId.length > 160) {
    res.status(400).json({ error: "A valid anonymous session identifier is required." })
    return
  }

  const userAgent =
    typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : null

  const analyticsService = req.scope.resolve<AnalyticsModuleService>(ANALYTICS_MODULE)
  const result = await analyticsService.recordStorefrontEvent({
    event: validation.data,
    sessionId,
    userAgent,
  })

  res.status(result.recorded ? 201 : 202).json({
    ok: true,
    recorded: result.recorded,
    is_bot: result.is_bot,
    forwarders_enabled: analyticsService.getEnabledForwarders().length,
  })
}
