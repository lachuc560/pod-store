import type { MedusaContainer } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { escapeHtml } from "@pod-store/personalizer"
import { POD_MODULE } from "../modules/pod"
import type PodModuleService from "../modules/pod/service"
import { emailHeading, emailLink, emailParagraph, emailRows, renderEmailLayout } from "./emails/layout"
import { resolveStoreName, resolveStoreUrl } from "./store-url"
import type { OrderGraphRow } from "./order-confirmation-builder"

export interface OrderCancellationEmailData {
  storeName: string
  storefrontUrl: string
  orderNumber: string
  lines: Array<{ title: string; variant_title?: string | null; quantity: number }>
  /** Who cancelled. The shop version must not say "as you asked". Defaults to the customer. */
  cancelledBy?: "customer" | "shop"
}

export function renderOrderCancellationEmailHtml(data: OrderCancellationEmailData): string {
  const cleanOrderNum = String(data.orderNumber).replace(/^#/, "")
  const supportUrl = `${data.storefrontUrl.replace(/\/+$/, "")}/support?order=${encodeURIComponent(cleanOrderNum)}`
  return renderEmailLayout({
    storeName: data.storeName,
    title: `Order #${cleanOrderNum} canceled`,
    heading: "Your order is canceled",
    bodyHtml: [
      emailParagraph(
        `We canceled order <strong>#${escapeHtml(cleanOrderNum)}</strong>. Nothing from this order will be made or shipped.`
      ),
      emailParagraph(
        "If you were charged, the money goes back to the payment method you used. Your bank may take a few days to show it."
      ),
      emailHeading("Canceled items"),
      emailRows(
        data.lines.map((line) => ({
          left: `${escapeHtml(line.title)}${
            line.variant_title
              ? ` <span style="color:#4b5563;">(${escapeHtml(line.variant_title)})</span>`
              : ""
          }`,
          right: `Qty ${line.quantity}`,
        }))
      ),
    ].join(""),
    footerHtml: `Did not ask for this? ${emailLink(supportUrl, "Contact support")}`,
  })
}

/**
 * Sends the shopper cancellation email once per order. The send is claimed first with a
 * unique idempotency key (scope "order-cancelled-email"), the same pattern as the
 * confirmation email, so retries and double clicks never send twice.
 */
export async function sendOrderCancellationEmailOnce(
  container: Pick<MedusaContainer, "resolve">,
  order: Pick<OrderGraphRow, "id" | "email" | "display_id" | "items">,
  options?: { cancelledBy?: "customer" | "shop" }
): Promise<{ sent: boolean; skipped?: boolean }> {
  if (!order.email) return { sent: false }
  const podService = container.resolve(POD_MODULE) as PodModuleService
  const compositeKey = `order-cancelled-email:${order.id}`

  const existing = await podService.listPodIdempotencyKeys(
    { composite_key: compositeKey },
    { take: 1 }
  )
  if (existing.length > 0) return { sent: false, skipped: true }

  try {
    await podService.createPodIdempotencyKeys({
      scope: "order-cancelled-email",
      idempotency_key: order.id,
      composite_key: compositeKey,
      request_hash: order.id,
      status_code: 200,
      response_body: { order_id: order.id, queued_at: new Date().toISOString() },
    })
  } catch {
    return { sent: false, skipped: true }
  }

  const orderNumber = order.display_id != null ? String(order.display_id) : order.id
  const storeName = resolveStoreName()
  const html = renderOrderCancellationEmailHtml({
    storeName,
    storefrontUrl: resolveStoreUrl(),
    orderNumber,
    cancelledBy: options?.cancelledBy,
    lines: (order.items || []).map((li) => ({
      title: li.title,
      variant_title: li.variant_title ?? null,
      quantity: Number(li.quantity || 1),
    })),
  })

  const notificationService = container.resolve(Modules.NOTIFICATION) as {
    createNotifications: (input: {
      to: string
      channel: string
      template: string
      data: Record<string, unknown>
    }) => Promise<unknown>
  }
  await notificationService.createNotifications({
    to: order.email,
    channel: "email",
    template: "order-cancelled",
    data: {
      order_id: order.id,
      order_number: `${orderNumber}-cancelled`,
      subject: `Order #${orderNumber} canceled (${storeName})`,
      html,
    },
  })
  return { sent: true }
}
