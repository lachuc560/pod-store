import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { SUPPORT_MODULE } from "../../../../../modules/support"
import type SupportModuleService from "../../../../../modules/support/service"
import { renderSupportAckEmailHtml } from "../../../../../lib/emails/support-ack"
import { resolveStoreName } from "../../../../../lib/store-url"
import {
  SupportTicketError,
  validateAndNormalizeSupportTicket,
} from "../../../../../modules/support/service"

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const headerIdem =
    typeof req.headers["idempotency-key"] === "string" ? req.headers["idempotency-key"] : null

  const validation = validateAndNormalizeSupportTicket(req.body, headerIdem)
  if (!validation.ok) {
    res.status(400).json({
      error: validation.error,
      ...(validation.field_errors ? { field_errors: validation.field_errors } : {}),
    })
    return
  }

  const data = validation.data
  const supportService = req.scope.resolve<SupportModuleService>(SUPPORT_MODULE)

  let created
  let replayed = false
  try {
    const outcome = await supportService.createSupportTicketAtomic({ data })
    created = outcome.ticket
    replayed = outcome.replayed
  } catch (err) {
    if (err instanceof SupportTicketError) {
      res.setHeader("Cache-Control", "no-store")
      res.status(err.status).json({ error: err.message })
      return
    }
    res.setHeader("Cache-Control", "no-store")
    res.status(500).json({
      error:
        "We could not submit your support request and attach your photo right now. Nothing was saved; please try again.",
    })
    return
  }

  if (replayed) {
    res.setHeader("Cache-Control", "no-store")
    res.status(200).json({
      ok: true,
      idempotent_replay: true,
      email_sent: Boolean(created.email_sent),
      ticket: {
        id: created.id,
        ticket_number: created.ticket_number,
        topic: created.topic,
        status: created.status,
        email_sent: Boolean(created.email_sent),
        created_at: created.created_at,
      },
    })
    return
  }

  // Attempt confirmation email (omitting user message text) and record whether send was accepted
  let emailSent = false
  const storeName = resolveStoreName()
  try {
    const notificationService = req.scope.resolve(Modules.NOTIFICATION) as {
      createNotifications: (input: {
        to: string
        channel: string
        template: string
        data: Record<string, unknown>
      }) => Promise<unknown>
    }
    const html = renderSupportAckEmailHtml({
      ticketNumber: created.ticket_number,
      topic: created.topic,
      orderNumber: created.order_number ?? null,
      productTitle: created.product_title ?? created.product_handle ?? null,
      storeName,
    })
    await notificationService.createNotifications({
      to: created.email,
      channel: "email",
      template: "support-ticket-confirmation",
      data: {
        subject: `Support request received (${created.ticket_number}) - ${storeName}`,
        html,
        order_id: created.ticket_number,
      },
    })
    emailSent = true
    await supportService.updateSupportTickets({
      id: created.id,
      email_sent: true,
    })
  } catch {
    // Email failure after durable ticket creation leaves email_sent = false so UI reflects reality
    emailSent = false
  }

  res.setHeader("Cache-Control", "no-store")
  res.status(201).json({
    ok: true,
    email_sent: emailSent,
    ticket: {
      id: created.id,
      ticket_number: created.ticket_number,
      topic: created.topic,
      status: created.status,
      email_sent: emailSent,
      created_at: created.created_at,
    },
  })
}
