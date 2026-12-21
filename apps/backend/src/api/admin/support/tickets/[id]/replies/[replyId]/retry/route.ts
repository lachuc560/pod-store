import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { adminSql, sqlRows } from "../../../../../../../../lib/admin-request"
import { deliverReply } from "../../../../../../../../modules/support/replies"
import { SupportTicketError } from "../../../../../../../../modules/support/service"
import { replyHttpStatus } from "../../route"

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const ticketId = String(req.params?.id || "").trim()
  const replyId = String(req.params?.replyId || "").trim()
  const db = adminSql(req)
  const [owned] = await sqlRows(
    db,
    `select 1 from "support_ticket_reply" where "id" = ? and "ticket_id" = ? and "deleted_at" is null`,
    [replyId, ticketId]
  )
  if (!owned) {
    res.status(404).json({ error: "Reply not found." })
    return
  }
  try {
    const result = await deliverReply(req.scope, db, replyId, {
      confirmResend: (req.body as { confirm_resend?: unknown } | undefined)?.confirm_resend === true,
    })
    res.status(replyHttpStatus(result.reply.status)).json(result)
  } catch (err) {
    if (err instanceof SupportTicketError) {
      res.status(err.status).json({ error: err.message })
      return
    }
    throw err
  }
}
