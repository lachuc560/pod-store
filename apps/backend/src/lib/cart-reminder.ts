import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { escapeHtml, formatMoney, type OrderConfirmationItem } from "@pod-store/personalizer"
import { POD_MODULE } from "../modules/pod"
import type PodModuleService from "../modules/pod/service"
import { type AuthoritativeCartTotals, retrieveBackendCartWithTotals } from "./cart-quote"
import { signEmailLink } from "./email-link-token"
import {
  emailButton,
  emailHeading,
  emailNote,
  emailParagraph,
  emailRows,
  renderEmailLayout,
} from "./emails/layout"
import { renderLinePreviewImages } from "./emails/preview-image"
import {
  buildUnsubscribeLinks,
  loadMarketingMailSettings,
  marketingMailBlockedReason,
  type MarketingMailSettings,
  renderMarketingFooter,
  resolveStoreName,
  resolveStoreUrl,
  sendMarketingEmail,
} from "./marketing-mail"
import { isUniqueConstraintError, MAIL_STUCK_SENDING_MS, type MarketingRunResult } from "./newsletter"
import { enrichOrderItems } from "./order-confirmation-builder"
import type { QueryGraphLike } from "./pagination"
import { type KnexQueryLike, resolvePgConnectionOptional } from "./upload-attachments"

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Keeps the per-cart consent in step with the checkout box. The latest submission wins: an
 * unticked box withdraws this cart's reminder (it does not unsubscribe the person).
 * Returns `fresh: true` only when the box was newly ticked for this cart and address, so
 * saving the same form again after an unsubscribe does not silently resubscribe anyone.
 */
export async function syncCartMarketingConsent(
  container: Pick<MedusaContainer, "resolve">,
  input: { cartId: string; email: string; consent: boolean; now?: Date }
): Promise<{ fresh: boolean }> {
  const podService = container.resolve(POD_MODULE) as PodModuleService
  const now = input.now ?? new Date()
  const find = async () =>
    (await podService.listPodCartReminders({ cart_id: input.cartId }, { take: 1 }))[0]
  let row = await find()
  if (!input.consent) {
    if (row?.status === "pending") {
      await podService.updatePodCartReminders({ id: row.id, status: "withdrawn" })
    }
    return { fresh: false }
  }
  if (!row) {
    try {
      await podService.createPodCartReminders({
        cart_id: input.cartId,
        email: input.email,
        consented_at: now,
      })
      return { fresh: true }
    } catch (err) {
      if (!isUniqueConstraintError(err)) throw err
      row = await find()
      if (!row) return { fresh: false }
    }
  }
  const fresh = row.email !== input.email || row.status === "withdrawn"
  if (fresh && ["pending", "withdrawn"].includes(row.status)) {
    await podService.updatePodCartReminders({
      id: row.id,
      email: input.email,
      consented_at: now,
      status: "pending",
    })
  }
  return { fresh }
}

/**
 * Everything that must be true at the moment of sending, in one place. Used both to list
 * candidates and, under a per-person lock, to claim a row.
 * A cart with an authorised or captured payment counts as ordered even if the order row is
 * still on its way.
 */
const ELIGIBLE_SQL = `
  r."status" = 'pending'
  and r."deleted_at" is null
  and c."completed_at" is null
  and c."deleted_at" is null
  and lower(c."email") = r."email"
  and exists (
    select 1 from "cart_line_item" li where li."cart_id" = c."id" and li."deleted_at" is null
  )
  and exists (
    select 1 from "newsletter_subscriber" ns
    where ns."email" = r."email" and ns."unsubscribed_at" is null and ns."deleted_at" is null
  )
  and not exists (
    select 1 from "order_cart" oc where oc."cart_id" = c."id" and oc."deleted_at" is null
  )
  and not exists (
    select 1 from "order" o
    where lower(o."email") = r."email" and o."deleted_at" is null and o."created_at" >= c."created_at"
  )
  and not exists (
    select 1 from "cart_payment_collection" cpc
    join "payment_collection" pc on pc."id" = cpc."payment_collection_id"
    where cpc."cart_id" = c."id" and cpc."deleted_at" is null and pc."deleted_at" is null
      and pc."status" in ('authorized', 'partially_authorized', 'partially_captured', 'completed')
  )
  and not exists (
    select 1 from "pod_cart_reminder" prev
    where prev."email" = r."email" and prev."id" <> r."id" and prev."deleted_at" is null
      and prev."status" in ('sending', 'sent', 'unknown') and prev."claimed_at" > ?
  )`

/** Last thing the shopper did: cart fields, any line (removed ones too), or the opt-in. */
const LAST_ACTIVITY_SQL = `greatest(
    c."updated_at",
    r."consented_at",
    coalesce((select max(greatest(li."updated_at", coalesce(li."deleted_at", li."updated_at")))
              from "cart_line_item" li where li."cart_id" = c."id"), c."updated_at")
  )`

async function claimReminder(
  pg: KnexQueryLike,
  input: { id: string; email: string; now: Date; idleBefore: Date; personSince: Date }
): Promise<boolean> {
  const run = async (trx: KnexQueryLike): Promise<boolean> => {
    // One claim at a time per address, so two carts cannot both pass the per-person limit.
    await trx.raw(`select pg_advisory_xact_lock(hashtext(?))`, [`pod-cart-reminder:${input.email}`])
    const res = await trx.raw(
      `update "pod_cart_reminder" r
       set "status" = 'sending', "claimed_at" = ?, "updated_at" = ?
       from "cart" c
       where r."id" = ? and c."id" = r."cart_id" and ${LAST_ACTIVITY_SQL} <= ? and ${ELIGIBLE_SQL}
       returning r."id"`,
      [input.now, input.now, input.id, input.idleBefore, input.personSince]
    )
    return Boolean(res.rows?.length)
  }
  if (!pg.transaction) throw new Error("Cart reminders need a transactional connection.")
  return pg.transaction(run)
}

async function allLinesStillSold(
  container: Pick<MedusaContainer, "resolve">,
  variantIds: string[]
): Promise<boolean> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
  const ids = [...new Set(variantIds)]
  const { data } = await query.graph({
    entity: "product_variant",
    fields: ["id", "product.status"],
    filters: { id: ids },
  })
  const sold = (data as Array<{ id: string; product?: { status?: string } | null }>).filter(
    (v) => v.product?.status === "published"
  )
  return sold.length === ids.length
}

export interface CartReminderEmailData {
  storeName: string
  storeUrl: string
  cartUrl: string
  unsubscribeUrl: string
  postalAddress: MarketingMailSettings["postalAddress"]
  linkValidDays: number
  items: OrderConfirmationItem[]
  totals: Pick<
    AuthoritativeCartTotals,
    "currency" | "subtotal" | "discount_total" | "promo_codes" | "shipping_estimate" | "total_estimate"
  >
}

export function renderCartReminderEmailHtml(data: CartReminderEmailData): string {
  const money = (n: number) => escapeHtml(formatMoney(n, data.totals.currency))
  const itemRows = data.items
    .map((item) => {
      const src = item.preview_image_src || item.thumbnail || ""
      const absolute = /^(https?:|cid:)/i.test(src)
        ? src
        : src
          ? `${data.storeUrl}/${src.replace(/^\/+/, "")}`
          : ""
      const answers = item.answers
        .map(
          (a) =>
            `<div style="margin-top:4px;font-size:14px;color:#4b5563;"><strong>${escapeHtml(a.label)}:</strong> ${escapeHtml(a.value)}</div>`
        )
        .join("")
      const cell = "padding:14px 0;border-bottom:1px solid #e3e5e9;vertical-align:top;"
      return `<tr>${
        absolute
          ? `<td width="96" style="${cell}width:96px;"><img src="${escapeHtml(absolute)}" alt="${escapeHtml(item.title)}" width="80" height="80" style="display:block;width:80px;height:80px;object-fit:cover;border-radius:8px;border:1px solid #e3e5e9;" /></td>`
          : ""
      }<td${absolute ? "" : ' colspan="2"'} style="${cell}font-size:15px;line-height:1.4;color:#14161a;"><strong>${escapeHtml(item.title)}</strong>${
        item.variant_title
          ? `<div style="font-size:14px;color:#4b5563;">${escapeHtml(item.variant_title)}</div>`
          : ""
      }<div style="font-size:14px;color:#4b5563;">Qty ${item.quantity} x ${money(item.unit_price)}</div>${answers}</td><td style="${cell}padding-left:12px;text-align:right;font-size:15px;font-weight:600;color:#14161a;white-space:nowrap;">${money(item.line_total)}</td></tr>`
    })
    .join("")

  const totalRows = [{ left: "Items", right: money(data.totals.subtotal) }]
  if (data.totals.discount_total > 0) {
    const codes = data.totals.promo_codes.join(", ")
    totalRows.push({
      left: `Discount${codes ? ` (${escapeHtml(codes)})` : ""}`,
      right: `-${money(data.totals.discount_total)}`,
    })
  }
  if (data.totals.shipping_estimate !== null) {
    totalRows.push({
      left: "Estimated shipping",
      right: data.totals.shipping_estimate === 0 ? "Free" : money(data.totals.shipping_estimate),
    })
  }
  totalRows.push({
    left: "<strong>Estimated total before tax</strong>",
    right: `<strong>${money(data.totals.total_estimate)}</strong>`,
  })

  return renderEmailLayout({
    storeName: data.storeName,
    title: "You left something in your cart",
    heading: "Your cart is saved",
    bodyHtml: [
      emailParagraph(
        "You started an order and did not finish it. Here is what is in your cart, with the details you added."
      ),
      `<table role="presentation" width="100%" style="width:100%;border-collapse:collapse;"><tbody>${itemRows}</tbody></table>`,
      emailHeading("Totals"),
      emailRows(totalRows),
      emailButton(data.cartUrl, "Return to your cart"),
      emailNote(
        `The link works on any device for ${data.linkValidDays} days. Prices, shipping and tax are confirmed at checkout. If you no longer want these items, you can ignore this email. We will not send another one about this cart.`
      ),
    ].join(""),
    footerHtml: renderMarketingFooter({
      storeName: data.storeName,
      reason: "You are getting this because you checked the email box at checkout.",
      unsubscribeUrl: data.unsubscribeUrl,
      postalAddress: data.postalAddress,
    }),
  })
}

export function buildCartRecoveryUrl(reminderId: string, linkValidDays: number, nowMs: number): string {
  const token = signEmailLink("cart-recovery", reminderId, { ttlMs: linkValidDays * DAY_MS, nowMs })
  return `${resolveStoreUrl()}/recover-cart?token=${encodeURIComponent(token)}`
}

/** Finds idle consenting carts and sends each its one reminder. Safe to run concurrently. */
export async function sendDueCartReminders(
  container: Pick<MedusaContainer, "resolve">,
  options: { nowMs?: number; limit?: number; pg?: KnexQueryLike; settings?: MarketingMailSettings } = {}
): Promise<MarketingRunResult> {
  const result: MarketingRunResult = { sent: 0, failed: 0, skipped: 0, blocked: null }
  const settings = options.settings ?? loadMarketingMailSettings()
  const cfg = settings.cartReminder
  if (!cfg?.enabled) return result
  const pg = options.pg ?? resolvePgConnectionOptional(container)
  if (!pg) throw new Error("Database connection is required to send cart reminders.")

  const nowMs = options.nowMs ?? Date.now()
  const now = new Date(nowMs)
  const idleBefore = new Date(nowMs - cfg.idleMinutes * 60_000)
  const oldestActivity = new Date(nowMs - cfg.maxIdleHours * 60 * 60_000)
  const personSince = new Date(nowMs - cfg.perPersonDays * DAY_MS)

  await pg.raw(
    `update "pod_cart_reminder" set "status" = 'unknown', "status_reason" = 'interrupted while sending', "updated_at" = ?
     where "status" = 'sending' and "claimed_at" < ? and "deleted_at" is null`,
    [now, new Date(nowMs - MAIL_STUCK_SENDING_MS)]
  )
  await pg.raw(
    `update "pod_cart_reminder" r set "status" = 'expired', "updated_at" = ?
     from "cart" c
     where c."id" = r."cart_id" and r."status" = 'pending' and r."deleted_at" is null
       and ${LAST_ACTIVITY_SQL} < ?`,
    [now, oldestActivity]
  )

  const due = await pg.raw(
    `select r."id", r."cart_id", r."email", ca."country_code"
     from "pod_cart_reminder" r
     join "cart" c on c."id" = r."cart_id"
     left join "cart_address" ca on ca."id" = c."shipping_address_id"
     where ${LAST_ACTIVITY_SQL} <= ? and ${ELIGIBLE_SQL}
     order by r."consented_at" asc
     limit ?`,
    [idleBefore, personSince, options.limit ?? 50]
  )
  const rows = due.rows || []
  if (rows.length === 0) return result

  result.blocked = marketingMailBlockedReason(settings)
  if (result.blocked) return result

  const podService = container.resolve(POD_MODULE) as PodModuleService
  for (const row of rows) {
    const id = String(row.id)
    const cartId = String(row.cart_id)
    const email = String(row.email)
    const finish = (status: "sent" | "unknown" | "skipped", reason: string | null = null) =>
      pg.raw(
        `update "pod_cart_reminder"
         set "status" = ?, "status_reason" = ?, "sent_at" = ?, "updated_at" = ? where "id" = ?`,
        [status, reason, status === "sent" ? now : null, now, id]
      )

    if (!(await claimReminder(pg, { id, email, now, idleBefore, personSince }))) {
      result.skipped += 1
      continue
    }

    let sending = false
    try {
      const loaded = await retrieveBackendCartWithTotals(
        container,
        cartId,
        typeof row.country_code === "string" ? row.country_code : null
      )
      const lines = loaded?.cart.items || []
      const variantIds = lines
        .map((li) => li.variant_id)
        .filter((v): v is string => typeof v === "string" && v.length > 0)
      if (
        !loaded ||
        lines.length === 0 ||
        variantIds.length !== lines.length ||
        !(await allLinesStillSold(container, variantIds))
      ) {
        await finish("skipped", "an item is no longer sold")
        result.skipped += 1
        continue
      }
      const subscriber = (await podService.listNewsletterSubscribers({ email }, { take: 1 }))[0]
      if (!subscriber || subscriber.unsubscribed_at) {
        await finish("skipped", "unsubscribed")
        result.skipped += 1
        continue
      }

      const graphLines = lines as unknown as Parameters<typeof enrichOrderItems>[1]
      const [items, previews] = await Promise.all([
        enrichOrderItems(container, graphLines),
        renderLinePreviewImages(container, graphLines),
      ])
      const links = buildUnsubscribeLinks(subscriber.id, nowMs)
      const storeName = resolveStoreName()
      const html = renderCartReminderEmailHtml({
        storeName,
        storeUrl: resolveStoreUrl(),
        cartUrl: buildCartRecoveryUrl(id, cfg.linkValidDays, nowMs),
        unsubscribeUrl: links.pageUrl,
        postalAddress: settings.postalAddress,
        linkValidDays: cfg.linkValidDays,
        items: items.map((item) => {
          const image = previews.get(item.id)
          return image ? { ...item, preview_image_src: `cid:${image.cid}` } : item
        }),
        totals: loaded.totals,
      })
      sending = true
      await sendMarketingEmail(container, {
        to: email,
        template: "cart-reminder",
        subject: `You left something in your cart at ${storeName}`,
        html,
        links,
        inlineImages: [...previews.values()],
        settings,
      })
      await finish("sent")
      result.sent += 1
    } catch (err) {
      // Once the provider was called the outcome is unknown; before that nothing left the shop.
      const reason = err instanceof Error ? err.message.slice(0, 300) : "unknown error"
      await finish(sending ? "unknown" : "skipped", reason)
      result.failed += 1
    }
  }
  return result
}
