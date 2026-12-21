import { errorMessage } from "../../../../../lib/error-message"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { adminActor, adminSql, sqlRows } from "../../../../../lib/admin-request"
import { FAILED_NOTIFICATION_WHERE } from "../../../../../modules/analytics/attention"

/**
 * Emails that are still correct when sent late. Password resets expire, and marketing email
 * must go through its own unsubscribe check, so neither is resent from here.
 */
export const RESENDABLE_TEMPLATES = ["order-cancelled", "support-ticket-confirmation"] as const

/**
 * Resends a failed email.
 * - `outbox` rows go back to the one-minute worker. A row whose outcome is unknown needs
 *   `confirm_resend: true`, because the customer may already have it.
 * - `notification` rows are sent now, after a compare-and-set claim on the original row.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = (req.body || {}) as { id?: unknown; source?: unknown; action?: unknown; confirm_resend?: unknown }
  const id = String(body.id || "").trim()
  const db = adminSql(req)
  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)

  if (body.source === "outbox") {
    if (body.action === "dismiss") {
      const actor = await adminActor(req, db)
      const dismissed = await sqlRows(
        db,
        `update "fulfil_email_outbox"
         set "status" = 'dropped', "last_error" = ? || coalesce("last_error", ''), "updated_at" = now()
         where "id" = ? and "status" in ('failed', 'needs_attention') and "deleted_at" is null returning "id"`,
        [`Dismissed by ${actor.name}. `, id]
      )
      if (!dismissed.length) return stale(res)
      res.status(200).json({ dismissed: true })
      return
    }
    const updated = await sqlRows(
      db,
      `update "fulfil_email_outbox"
       set "status" = 'pending', "attempts" = 0, "next_attempt_at" = now(), "claim_token" = null,
           "claimed_at" = null, "updated_at" = now()
       where "id" = ? and "deleted_at" is null
         and ("status" = 'failed' or ("status" = 'needs_attention' and ?)) returning "id"`,
      [id, body.confirm_resend === true]
    )
    if (!updated.length) return stale(res)
    res.status(200).json({ queued: true })
    return
  }

  const [original] = await sqlRows<{
    id: string
    to: string
    template: string
    data: Record<string, unknown>
  }>(
    db,
    `update "notification" n set "status" = 'pending', "updated_at" = now()
     where n."id" = ? and n."template" in (${RESENDABLE_TEMPLATES.map(() => "?").join(", ")})
       and ${FAILED_NOTIFICATION_WHERE}
     returning n."id", n."to", n."template", n."data"`,
    [id, ...RESENDABLE_TEMPLATES]
  )
  if (!original) return stale(res)

  let failure: string | null = null
  try {
    const notifications = req.scope.resolve(Modules.NOTIFICATION)
    await notifications.createNotifications({
      to: original.to,
      channel: "email",
      template: original.template,
      data: original.data,
      original_notification_id: original.id,
    })
  } catch (err) {
    failure = errorMessage(err)
    logger.error(`[admin] email resend failed notification=${original.id}: ${failure}`)
  }
  // The original keeps its failure on record; a successful resend row is what clears it.
  await db.raw(`update "notification" set "status" = 'failure', "updated_at" = now() where "id" = ?`, [
    original.id,
  ])
  if (failure) {
    res.status(502).json({ error: "The email could not be sent. Check the SMTP settings, then try again." })
    return
  }
  res.status(200).json({ sent: true })
}

function stale(res: MedusaResponse): void {
  res.status(409).json({ error: "This email changed since the list was loaded. Reload the list." })
}
