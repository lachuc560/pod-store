import type { MedusaContainer } from "@medusajs/framework/types"
import { POD_MODULE } from "../modules/pod"
import type PodModuleService from "../modules/pod/service"
import { verifyEmailLink, type VerifyEmailLinkResult } from "./email-link-token"
import { emailButton, emailParagraph, renderEmailLayout } from "./emails/layout"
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
import { type KnexQueryLike, resolvePgConnectionOptional } from "./upload-attachments"

export type MarketingConsentSource = "storefront-footer" | "checkout" | "unsubscribe-page" | (string & {})

const CONFIRM_EVERY_MS = 24 * 60 * 60 * 1000
const WELCOME_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
export const MAIL_STUCK_SENDING_MS = 15 * 60 * 1000

export function isUniqueConstraintError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false
  const e = err as { code?: string; message?: string; cause?: { code?: string } }
  if (e.code === "23505" || e.cause?.code === "23505") return true
  return typeof e.message === "string" && /unique|duplicate key|already exists/i.test(e.message)
}

/**
 * Records an explicit opt-in. Callers must only use it for something the person just did
 * (submitted the form, ticked the box). An active subscription is left untouched.
 * An address that had unsubscribed stays unsubscribed: anyone can type it into the form, so its
 * owner gets one email asking to confirm, at most once a day, and only their click counts.
 */
export async function recordMarketingConsent(
  container: Pick<MedusaContainer, "resolve">,
  input: { email: string; source: MarketingConsentSource; now?: Date }
): Promise<void> {
  const podService = container.resolve(POD_MODULE) as PodModuleService
  const now = input.now ?? new Date()
  let row = (await podService.listNewsletterSubscribers({ email: input.email }, { take: 1 }))[0]
  if (!row) {
    try {
      await podService.createNewsletterSubscribers({
        email: input.email,
        consented_at: now,
        source: input.source,
        consent_source: input.source,
        welcome_status: "pending",
      })
      return
    } catch (err) {
      // A concurrent request created the row first; fall through and treat it as existing.
      if (!isUniqueConstraintError(err)) throw err
      row = (await podService.listNewsletterSubscribers({ email: input.email }, { take: 1 }))[0]
    }
  }
  if (row?.unsubscribed_at) {
    const lastAsked = row.welcome_claimed_at ? new Date(row.welcome_claimed_at).getTime() : 0
    if (row.welcome_status === "confirm" || row.welcome_status === "sending") return
    // A welcome email does not count as having asked; only an earlier confirmation does.
    const asked = row.welcome_status === "confirm_sent" || row.welcome_status === "unknown"
    if (asked && now.getTime() - lastAsked < CONFIRM_EVERY_MS) return
    await podService.updateNewsletterSubscribers({ id: row.id, welcome_status: "confirm" })
  }
}

export type EmailPreferenceAction = "check" | "unsubscribe" | "resubscribe"

/**
 * Applies a signed unsubscribe link. Repeating an action is a no-op with the same answer, and
 * a link whose row is gone answers like any other, so nothing here reveals who is subscribed.
 */
export async function applyEmailPreference(
  container: Pick<MedusaContainer, "resolve">,
  input: {
    token: unknown
    action: EmailPreferenceAction
    source: "link" | "one-click"
    nowMs?: number
  }
): Promise<VerifyEmailLinkResult> {
  const nowMs = input.nowMs ?? Date.now()
  const verified = verifyEmailLink("unsubscribe", input.token, { nowMs })
  if (!verified.ok || input.action === "check") return verified
  const podService = container.resolve(POD_MODULE) as PodModuleService
  const row = (await podService.listNewsletterSubscribers({ id: verified.id }, { take: 1 }))[0]
  if (!row) return verified
  if (input.action === "unsubscribe" && !row.unsubscribed_at) {
    await podService.updateNewsletterSubscribers({
      id: row.id,
      unsubscribed_at: new Date(nowMs),
      unsubscribe_source: input.source,
    })
  }
  if (input.action === "resubscribe" && row.unsubscribed_at) {
    await podService.updateNewsletterSubscribers({
      id: row.id,
      unsubscribed_at: null,
      unsubscribe_source: null,
      consented_at: new Date(nowMs),
      consent_source: "unsubscribe-page",
    })
  }
  return verified
}

export function renderWelcomeEmailHtml(input: {
  storeName: string
  storeUrl: string
  unsubscribeUrl: string
  postalAddress: MarketingMailSettings["postalAddress"]
}): string {
  return renderEmailLayout({
    storeName: input.storeName,
    title: `You are on the ${input.storeName} email list`,
    heading: "You are on the list",
    bodyHtml: [
      emailParagraph(
        "Thanks for signing up. We will email you when new seasonal designs arrive and before holiday order cut-off dates."
      ),
      emailParagraph(
        "Most of our gifts can carry a name, a date or a photo. You see a live preview before you buy."
      ),
      emailButton(input.storeUrl, "Browse the shop"),
    ].join(""),
    footerHtml: renderMarketingFooter({
      storeName: input.storeName,
      reason: `You are getting this because you asked for email from ${input.storeName}.`,
      unsubscribeUrl: input.unsubscribeUrl,
      postalAddress: input.postalAddress,
    }),
  })
}

export function renderResubscribeEmailHtml(input: {
  storeName: string
  confirmUrl: string
  postalAddress: MarketingMailSettings["postalAddress"]
  unsubscribeUrl: string
}): string {
  return renderEmailLayout({
    storeName: input.storeName,
    title: `Confirm email from ${input.storeName}`,
    heading: "Do you want our emails again?",
    bodyHtml: [
      emailParagraph(
        "Someone entered this address to get our news and gift ideas. It was unsubscribed before, so we will not send anything unless you confirm."
      ),
      emailButton(input.confirmUrl, "Yes, subscribe me"),
      emailParagraph("If this was not you, ignore this email. You stay unsubscribed."),
    ].join(""),
    footerHtml: renderMarketingFooter({
      storeName: input.storeName,
      reason: "You are getting this one email because your address was entered in our sign-up form.",
      unsubscribeUrl: input.unsubscribeUrl,
      postalAddress: input.postalAddress,
    }),
  })
}

export interface MarketingRunResult {
  sent: number
  failed: number
  skipped: number
  blocked: string | null
}

/**
 * Sends each new subscriber one welcome email. The row is claimed with a compare-and-set
 * before the send. A failed or interrupted send becomes `unknown` and is not repeated.
 */
export async function sendPendingWelcomeEmails(
  container: Pick<MedusaContainer, "resolve">,
  options: { nowMs?: number; limit?: number; pg?: KnexQueryLike; settings?: MarketingMailSettings } = {}
): Promise<MarketingRunResult> {
  const pg = options.pg ?? resolvePgConnectionOptional(container)
  if (!pg) throw new Error("Database connection is required to send welcome emails.")
  const now = new Date(options.nowMs ?? Date.now())
  const result: MarketingRunResult = { sent: 0, failed: 0, skipped: 0, blocked: null }
  const pendingFrom = new Date(now.getTime() - WELCOME_MAX_AGE_MS)

  await pg.raw(
    `update "newsletter_subscriber" set "welcome_status" = 'unknown', "updated_at" = ?
     where "welcome_status" = 'sending' and "welcome_claimed_at" < ? and "deleted_at" is null`,
    [now, new Date(now.getTime() - MAIL_STUCK_SENDING_MS)]
  )
  // A welcome that could not go out for a week (no postal address yet) is dropped, not sent late.
  await pg.raw(
    `update "newsletter_subscriber" set "welcome_status" = 'expired', "updated_at" = ?
     where "welcome_status" = 'pending' and "consented_at" < ? and "deleted_at" is null`,
    [now, pendingFrom]
  )

  const pending = await pg.raw(
    `select "id", "email", "welcome_status" from "newsletter_subscriber"
     where "deleted_at" is null and (("welcome_status" = 'pending' and "unsubscribed_at" is null)
       or ("welcome_status" = 'confirm' and "unsubscribed_at" is not null))
     order by "consented_at" asc limit ?`,
    [options.limit ?? 100]
  )
  const rows = pending.rows || []
  if (rows.length === 0) return result

  const settings = options.settings ?? loadMarketingMailSettings()
  result.blocked = marketingMailBlockedReason(settings)
  if (result.blocked) return result

  for (const row of rows) {
    const id = String(row.id)
    const confirm = row.welcome_status === "confirm"
    const claimed = await pg.raw(
      `update "newsletter_subscriber"
       set "welcome_status" = 'sending', "welcome_claimed_at" = ?, "updated_at" = ?
       where "id" = ? and "welcome_status" = ? and "deleted_at" is null
         and ("unsubscribed_at" is not null) = ?
       returning "email"`,
      [now, now, id, confirm ? "confirm" : "pending", confirm]
    )
    const email = claimed.rows?.[0]?.email
    if (typeof email !== "string") {
      result.skipped += 1
      continue
    }
    try {
      const links = buildUnsubscribeLinks(id, now.getTime())
      const storeName = resolveStoreName()
      await sendMarketingEmail(container, {
        to: email,
        template: confirm ? "newsletter-confirm" : "newsletter-welcome",
        subject: confirm ? `Confirm email from ${storeName}` : `You are on the ${storeName} email list`,
        html: confirm
          ? renderResubscribeEmailHtml({
              storeName,
              confirmUrl: `${links.pageUrl}&confirm=1`,
              unsubscribeUrl: links.pageUrl,
              postalAddress: settings.postalAddress,
            })
          : renderWelcomeEmailHtml({
              storeName,
              storeUrl: resolveStoreUrl(),
              unsubscribeUrl: links.pageUrl,
              postalAddress: settings.postalAddress,
            }),
        links,
        settings,
      })
      await pg.raw(
        `update "newsletter_subscriber" set "welcome_status" = ?, "welcome_sent_at" = ?, "updated_at" = ? where "id" = ?`,
        [confirm ? "confirm_sent" : "sent", now, now, id]
      )
      result.sent += 1
    } catch {
      await pg.raw(
        `update "newsletter_subscriber" set "welcome_status" = 'unknown', "updated_at" = ? where "id" = ?`,
        [now, id]
      )
      result.failed += 1
    }
  }
  return result
}
