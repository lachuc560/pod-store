import { errorMessage } from "../lib/error-message"
import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { escapeHtml } from "@pod-store/personalizer"
import { AuthWorkflowEvents, ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { emailButton, emailNote, emailParagraph, renderEmailLayout } from "../lib/emails/layout"
import { resolveStoreName, resolveStoreUrl } from "../lib/store-url"

// Matches Medusa's generateResetPasswordTokenWorkflow RESET_PASSWORD_TOKEN_TTL_SECONDS (900s = 15m)
export const DEFAULT_PASSWORD_RESET_TTL_SECONDS = 15 * 60

/**
 * Derive the actual token lifetime in seconds from the signed JWT payload (`exp - iat`),
 * falling back to DEFAULT_PASSWORD_RESET_TTL_SECONDS if not present.
 */
export function extractResetTokenTtlSeconds(token: string): number {
  const parts = token.split(".")
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(
        Buffer.from(parts[1], "base64url").toString("utf8")
      ) as { exp?: unknown; iat?: unknown }
      if (
        typeof payload.exp === "number" &&
        typeof payload.iat === "number" &&
        Number.isFinite(payload.exp) &&
        Number.isFinite(payload.iat) &&
        payload.exp > payload.iat
      ) {
        return Math.round(payload.exp - payload.iat)
      }
    } catch {
      // Fall back to default configured lifetime
    }
  }
  return DEFAULT_PASSWORD_RESET_TTL_SECONDS
}

export function formatResetExpiryPhrase(ttlSeconds: number): string {
  const safeSeconds = Math.max(60, Math.round(ttlSeconds))
  if (safeSeconds % 3600 === 0) {
    const hours = safeSeconds / 3600
    return hours === 1 ? "1 hour" : `${hours} hours`
  }
  const minutes = Math.max(1, Math.round(safeSeconds / 60))
  return minutes === 1 ? "1 minute" : `${minutes} minutes`
}

export function buildPasswordResetEmailHtml(input: {
  storeName: string
  resetUrl: string
  email: string
  ttlSeconds?: number
}): string {
  const expiryPhrase = formatResetExpiryPhrase(
    input.ttlSeconds ?? DEFAULT_PASSWORD_RESET_TTL_SECONDS
  )
  return renderEmailLayout({
    storeName: input.storeName,
    title: `Reset your ${input.storeName} password`,
    heading: "Reset your password",
    bodyHtml: [
      emailParagraph(
        `Someone asked to reset the password for ${escapeHtml(input.email)}. If that was you, choose a new one below.`
      ),
      emailButton(input.resetUrl, "Choose a new password"),
      emailNote(
        `This link expires in ${escapeHtml(expiryPhrase)}. If you did not ask for this, ignore this email and your password stays the same.`
      ),
    ].join(""),
    footerHtml: `Button not working? Copy this address into your browser:<br />${escapeHtml(input.resetUrl)}`,
  })
}

export default async function customerPasswordResetHandler({
  event: { data },
  container,
}: SubscriberArgs<{
  entity_id?: string
  token?: string
  actor_type?: string
  metadata?: Record<string, unknown>
}>) {
  if (!data || data.actor_type !== "customer") return
  const email = typeof data.entity_id === "string" ? data.entity_id.trim() : ""
  const token = typeof data.token === "string" ? data.token.trim() : ""
  if (!email || !token) return

  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const storeName = resolveStoreName()
  const storefrontOrigin = resolveStoreUrl()
  const resetUrl = `${storefrontOrigin}/account/reset-password?token=${encodeURIComponent(
    token
  )}&email=${encodeURIComponent(email)}`
  const ttlSeconds = extractResetTokenTtlSeconds(token)

  try {
    const notificationService = container.resolve(Modules.NOTIFICATION) as {
      createNotifications: (input: {
        to: string
        channel: string
        template: string
        data: Record<string, unknown>
      }) => Promise<unknown>
    }
    const html = buildPasswordResetEmailHtml({ storeName, resetUrl, email, ttlSeconds })
    await notificationService.createNotifications({
      to: email,
      channel: "email",
      template: "customer-password-reset",
      data: {
        subject: `Reset your ${storeName} password`,
        html,
        email,
        reset_url: resetUrl,
        ttl_seconds: ttlSeconds,
      },
    })
  } catch (err) {
    logger.error(
      `[customer-password-reset] Failed to send reset email: ${
        errorMessage(err)
      }`
    )
  }
}

export const config: SubscriberConfig = {
  event: AuthWorkflowEvents.PASSWORD_RESET,
}
