import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { adminActor, adminSql } from "../../../../../../lib/admin-request"
import { createAndSendReply, validateReplyInput } from "../../../../../../modules/support/replies"
import { SupportTicketError } from "../../../../../../modules/support/service"

/** Emails the customer. Answers 200 only when the mail was accepted, 502 when it was not. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const parsed = validateReplyInput(req.body)
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error })
    return
  }
  const db = adminSql(req)
  const actor = await adminActor(req, db)
  try {
    const result = await createAndSendReply(req.scope, db, {
      ticketId: String(req.params?.id || "").trim(),
      body: parsed.body,
      idempotencyKey: parsed.idempotencyKey,
      closeTicket: parsed.closeTicket,
      authorId: actor.id,
      authorName: actor.name,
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

export function replyHttpStatus(status: string): number {
  if (status === "sent") return 200
  return status === "failed" || status === "unknown" ? 502 : 202
}
