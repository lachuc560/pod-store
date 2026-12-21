import type { MedusaContainer } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { escapeHtml } from "@pod-store/personalizer"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { resolveRepoDataDir } from "./catalog-data"
import { signEmailLink, UNSUBSCRIBE_LINK_TTL_MS } from "./email-link-token"
import { emailLink } from "./emails/layout"
import type { InlineEmailImage } from "./emails/preview-image"
import { resolveStoreName, resolveStoreUrl } from "./store-url"

export interface CartReminderSettings {
  enabled: boolean
  idleMinutes: number
  maxIdleHours: number
  perPersonDays: number
  linkValidDays: number
}

export interface MarketingMailSettings {
  postalAddress: { text: string; placeholder: boolean } | null
  /** Null when the block is missing or malformed: the reminder is then off. */
  cartReminder: CartReminderSettings | null
}

function positive(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null
}

export function loadMarketingMailSettings(dataDir = resolveRepoDataDir()): MarketingMailSettings {
  const raw = JSON.parse(readFileSync(join(dataDir, "site.json"), "utf8")) as {
    marketingEmail?: { postalAddress?: { text?: unknown; placeholder?: unknown } }
    cartReminder?: Record<string, unknown>
  }
  const text =
    typeof raw.marketingEmail?.postalAddress?.text === "string"
      ? raw.marketingEmail.postalAddress.text.trim()
      : ""
  const r = raw.cartReminder
  const idleMinutes = positive(r?.idleMinutes)
  const maxIdleHours = positive(r?.maxIdleHours)
  const perPersonDays = positive(r?.perPersonDays)
  const linkValidDays = positive(r?.linkValidDays)
  return {
    postalAddress: text
      ? { text, placeholder: raw.marketingEmail?.postalAddress?.placeholder === true }
      : null,
    cartReminder:
      r && idleMinutes && maxIdleHours && perPersonDays && linkValidDays
        ? { enabled: r.enabled === true, idleMinutes, maxIdleHours, perPersonDays, linkValidDays }
        : null,
  }
}

/**
 * Marketing mail must carry a real postal address. In production nothing is sent while it is
 * missing or still a placeholder. Order, account and support mail never goes through here.
 */
export function marketingMailBlockedReason(
  settings: Pick<MarketingMailSettings, "postalAddress">,
  env: Record<string, string | undefined> = process.env
): string | null {
  if ((env.NODE_ENV || "").trim().toLowerCase() !== "production") return null
  if (!settings.postalAddress) return "data/site.json marketingEmail.postalAddress is missing."
  if (settings.postalAddress.placeholder) {
    return "data/site.json marketingEmail.postalAddress is still a placeholder."
  }
  return null
}

export interface UnsubscribeLinks {
  /** Page with a confirm button. Opening it changes nothing. */
  pageUrl: string
  /** RFC 8058 target for the mailbox provider's own unsubscribe button (POST only). */
  oneClickUrl: string
}

export function buildUnsubscribeLinks(subscriberId: string, nowMs = Date.now()): UnsubscribeLinks {
  const token = encodeURIComponent(
    signEmailLink("unsubscribe", subscriberId, { ttlMs: UNSUBSCRIBE_LINK_TTL_MS, nowMs })
  )
  const base = resolveStoreUrl()
  return {
    pageUrl: `${base}/unsubscribe?token=${token}`,
    oneClickUrl: `${base}/unsubscribe/one-click?token=${token}`,
  }
}

export function renderMarketingFooter(input: {
  storeName: string
  reason: string
  unsubscribeUrl: string
  postalAddress: MarketingMailSettings["postalAddress"]
}): string {
  const address =
    input.postalAddress && !input.postalAddress.placeholder
      ? input.postalAddress.text
      : "Postal address not set yet (test email)"
  return [
    `${escapeHtml(input.reason)} ${emailLink(input.unsubscribeUrl, "Unsubscribe")}`,
    `${escapeHtml(input.storeName)}, ${escapeHtml(address)}`,
  ].join("<br />")
}

/** The single exit for marketing mail: the gate and the unsubscribe headers cannot be skipped. */
export async function sendMarketingEmail(
  container: Pick<MedusaContainer, "resolve">,
  input: {
    to: string
    template: string
    subject: string
    html: string
    links: UnsubscribeLinks
    inlineImages?: InlineEmailImage[]
    settings: Pick<MarketingMailSettings, "postalAddress">
  }
): Promise<void> {
  const blocked = marketingMailBlockedReason(input.settings)
  if (blocked) throw new Error(`Marketing email refused: ${blocked}`)
  const notificationService = container.resolve(Modules.NOTIFICATION) as {
    createNotifications: (n: {
      to: string
      channel: string
      template: string
      data: Record<string, unknown>
    }) => Promise<unknown>
  }
  await notificationService.createNotifications({
    to: input.to,
    channel: "email",
    template: input.template,
    data: {
      subject: input.subject,
      html: input.html,
      headers: {
        "List-Unsubscribe": `<${input.links.oneClickUrl}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
      ...(input.inlineImages?.length ? { inline_images: input.inlineImages } : {}),
    },
  })
}

export { resolveStoreName, resolveStoreUrl }
