import type { INotificationModuleService, MedusaContainer } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { escapeHtml } from "@pod-store/personalizer"
import {
  emailButton,
  emailPanel,
  emailParagraph,
  renderEmailLayout,
} from "../../lib/emails/layout"
import { resolveStoreName, resolveStoreUrl } from "../../lib/store-url"
import { REVIEWS_MODULE } from "./index"
import type ReviewsModuleService from "./service"
import { signReviewToken } from "./signed-link"

export interface ReviewInviteEmailItem {
  productTitle: string
  reviewUrl: string
}

export interface ReviewInviteEmailData {
  storeName: string
  orderNumber: string
  customerEmail: string
  customerName?: string | null
  items: ReviewInviteEmailItem[]
}

export function renderReviewInviteEmailHtml(data: ReviewInviteEmailData): string {
  const cleanOrder = String(data.orderNumber).replace(/^#/, "")
  const several = data.items.length > 1
  return renderEmailLayout({
    storeName: data.storeName,
    title: `How did order #${cleanOrder} turn out?`,
    heading: "How did your order turn out?",
    bodyHtml: [
      data.customerName ? emailParagraph(`Hi ${escapeHtml(data.customerName)},`) : "",
      emailParagraph(
        `Your order <strong>#${escapeHtml(cleanOrder)}</strong> has been delivered. If you have a moment, leave an honest review so other shoppers know what to expect.`
      ),
      ...data.items.map((item) =>
        emailPanel(
          `<strong>${escapeHtml(item.productTitle)}</strong>${emailButton(item.reviewUrl, "Leave a review")}`
        )
      ),
    ].join(""),
    footerHtml: `${several ? "Each link works" : "The link works"} for 30 days and only for the item you bought.<br />Sent by ${escapeHtml(data.storeName)}.`,
  })
}

export interface DeliveredOrderLineForInvite {
  order_line_id: string
  product_id: string
  product_handle: string
  product_title: string
}

export async function issueReviewInvitesForDeliveredOrder(
  container: Pick<MedusaContainer, "resolve">,
  input: {
    orderId: string
    orderNumber: string
    customerEmail: string
    customerName?: string | null
    lines: DeliveredOrderLineForInvite[]
    isDryRun?: boolean
  }
): Promise<{ created: number; emailed: boolean }> {
  if (!input.customerEmail || input.lines.length === 0) {
    return { created: 0, emailed: false }
  }
  // Never email shoppers from a dry-run simulation in production
  const isProd = (process.env.NODE_ENV || "").toLowerCase() === "production"
  if (isProd && input.isDryRun) {
    return { created: 0, emailed: false }
  }

  const reviewsService = container.resolve<ReviewsModuleService>(REVIEWS_MODULE)
  const storefrontUrl = resolveStoreUrl()
  const storeName = resolveStoreName()

  const emailItems: ReviewInviteEmailItem[] = []
  let created = 0

  for (const line of input.lines) {
    if (!line.order_line_id || !line.product_id || !line.product_handle) continue
    const existing = await reviewsService.listReviewInvites(
      { order_line_id: line.order_line_id },
      { take: 1 }
    )
    if (existing.length > 0) continue

    const inviteId = `revinv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
    const { token, tokenHash, expiresAt } = signReviewToken({
      invite_id: inviteId,
      order_id: input.orderId,
      order_line_id: line.order_line_id,
      product_id: line.product_id,
      product_handle: line.product_handle,
    })

    await reviewsService.createReviewInvites({
      id: inviteId,
      order_id: input.orderId,
      order_line_id: line.order_line_id,
      product_id: line.product_id,
      product_handle: line.product_handle,
      product_title: line.product_title,
      customer_email: input.customerEmail,
      customer_name: input.customerName ?? null,
      token_hash: tokenHash,
      expires_at: expiresAt,
      sent_at: new Date(),
      used_at: null,
    })

    created += 1
    emailItems.push({
      productTitle: line.product_title,
      reviewUrl: `${storefrontUrl}/review?token=${encodeURIComponent(token)}`,
    })
  }

  if (emailItems.length === 0) {
    return { created: 0, emailed: false }
  }

  const cleanOrder = String(input.orderNumber).replace(/^#/, "")
  const html = renderReviewInviteEmailHtml({
    storeName,
    orderNumber: cleanOrder,
    customerEmail: input.customerEmail,
    customerName: input.customerName,
    items: emailItems,
  })

  const notificationService = container.resolve(Modules.NOTIFICATION) as INotificationModuleService
  await notificationService.createNotifications({
    to: input.customerEmail,
    channel: "email",
    template: "review-invite",
    data: {
      order_number: `${cleanOrder}-review-invite`,
      subject: `How did your order #${cleanOrder} turn out? (${storeName})`,
      html,
    },
  })

  return { created, emailed: true }
}
