import { errorMessage } from "../../../../lib/error-message"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { applyEmailPreference, type EmailPreferenceAction } from "../../../../lib/newsletter"

const ACTIONS = new Set<EmailPreferenceAction>(["check", "unsubscribe", "resubscribe"])

/**
 * POST only. The signed token from the email is the proof; no session is involved.
 * The answer says whether the link is usable, never whether the address was subscribed.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>
  const action = body.action as EmailPreferenceAction
  res.setHeader("Cache-Control", "no-store")
  if (!ACTIONS.has(action)) {
    res.status(400).json({ ok: false, reason: "invalid" })
    return
  }
  try {
    const result = await applyEmailPreference(req.scope, {
      token: body.token,
      action,
      source: body.source === "one-click" ? "one-click" : "link",
    })
    if (!result.ok) {
      res.status(result.reason === "expired" ? 410 : 400).json({ ok: false, reason: result.reason })
      return
    }
    res.status(200).json({ ok: true })
  } catch (err) {
    const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)
    logger.error(`POST /store/pod/email-preferences failed: ${errorMessage(err)}`)
    res.status(500).json({ ok: false, reason: "error" })
  }
}
