import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { adminSql, sqlRows } from "../../../../../lib/admin-request"
import { SUPPORT_MODULE } from "../../../../../modules/support"
import type SupportModuleService from "../../../../../modules/support/service"
import { listReplies } from "../../../../../modules/support/replies"
import { getTopicLabel, validateAdminTicketUpdate } from "../../../../../modules/support/service"

const SAFE_TICKET_ID = /^[a-zA-Z0-9_-]{4,80}$/

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = String(req.params?.id || "").trim()
  if (!SAFE_TICKET_ID.test(id)) {
    res.status(400).json({ error: "Invalid ticket id." })
    return
  }
  const supportService = req.scope.resolve<SupportModuleService>(SUPPORT_MODULE)
  const rows = await supportService.listSupportTickets({ id }, { take: 1 })
  if (!rows[0]) {
    res.status(404).json({ error: "Support ticket not found." })
    return
  }

  const ticket = rows[0]
  const db = adminSql(req)
  const orderNumber = (ticket.order_number || "").replace(/^#/, "").trim()
  const [replies, orders, otherTickets] = await Promise.all([
    listReplies(db, ticket.id),
    orderNumber
      ? sqlRows<{ id: string; display_id: number; email: string | null; status: string; created_at: string }>(
          db,
          `select "id", "display_id", "email", "status", "created_at" from "order"
           where "deleted_at" is null and ("display_id"::text = ? or "id" = ?) limit 1`,
          [orderNumber, orderNumber]
        )
      : Promise.resolve([]),
    sqlRows<{ id: string; ticket_number: string; topic: string; status: string; created_at: string }>(
      db,
      `select "id", "ticket_number", "topic", "status", "created_at" from "support_ticket"
       where "deleted_at" is null and "email" = ? and "id" <> ? order by "created_at" desc limit 5`,
      [ticket.email, ticket.id]
    ),
  ])
  const order = orders[0]
  res.status(200).json({
    ticket: { ...ticket, topic_label: getTopicLabel(ticket.topic) },
    replies,
    // The order number was typed by the shopper, so it proves nothing about who is writing.
    order: order
      ? {
          id: order.id,
          display_id: order.display_id,
          status: order.status,
          created_at: order.created_at,
          email_matches: (order.email || "").toLowerCase() === ticket.email.toLowerCase(),
        }
      : null,
    other_tickets: otherTickets.map((t) => ({ ...t, topic_label: getTopicLabel(t.topic) })),
  })
}

export async function PATCH(req: MedusaRequest, res: MedusaResponse) {
  const id = String(req.params?.id || "").trim()
  if (!SAFE_TICKET_ID.test(id)) {
    res.status(400).json({ error: "Invalid ticket id." })
    return
  }

  const parsed = validateAdminTicketUpdate(req.body)
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error })
    return
  }

  const supportService = req.scope.resolve<SupportModuleService>(SUPPORT_MODULE)
  const rows = await supportService.listSupportTickets({ id }, { take: 1 })
  if (!rows[0]) {
    res.status(404).json({ error: "Support ticket not found." })
    return
  }

  const patch: Record<string, unknown> = { id }
  if (parsed.status !== undefined) patch.status = parsed.status
  // `reply_note` is an internal note. It is never emailed, so it does not count as a reply;
  // POST /admin/support/tickets/:id/replies is what reaches the customer.
  if (parsed.reply_note !== undefined) patch.reply_note = parsed.reply_note

  const updated = await supportService.updateSupportTickets(patch)
  res.status(200).json({ ticket: updated })
}

export async function DELETE(req: MedusaRequest, res: MedusaResponse) {
  const id = String(req.params?.id || "").trim()
  if (!SAFE_TICKET_ID.test(id)) {
    res.status(400).json({ error: "Invalid ticket id." })
    return
  }
  const supportService = req.scope.resolve<SupportModuleService>(SUPPORT_MODULE)
  const rows = await supportService.listSupportTickets({ id }, { take: 1 })
  if (!rows[0]) {
    res.status(404).json({ error: "Support ticket not found." })
    return
  }
  await supportService.deleteSupportTickets([id])
  res.status(200).json({ ok: true, deleted_id: id })
}
