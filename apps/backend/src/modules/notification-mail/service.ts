import { AbstractNotificationProviderService } from "@medusajs/framework/utils"
import type {
  Logger,
  ProviderSendNotificationDTO,
  ProviderSendNotificationResultsDTO,
} from "@medusajs/framework/types"
import {
  renderOrderConfirmationEmailHtml,
  type OrderConfirmationData,
} from "@pod-store/personalizer"
import { mkdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import {
  buildMimeMessage,
  htmlToText,
  inlineImagesAsDataUris,
  pickExtraHeaders,
  pickInlineImages,
} from "./message"
import { sendViaSmtp, type SmtpConfig } from "./smtp-client"

export interface MailNotificationOptions {
  mailLogDir?: string
  smtp?: SmtpConfig | null
  defaultFrom?: string
}

type InjectedDependencies = {
  logger?: Logger
}

function safeFileSlug(input: string): string {
  return input.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "mail"
}

export function resolveMailLogDir(customDir?: string): string {
  if (customDir && customDir.trim()) return resolve(customDir.trim())
  if (process.env.MAIL_LOG_DIR && process.env.MAIL_LOG_DIR.trim()) {
    return resolve(process.env.MAIL_LOG_DIR.trim())
  }
  // When running inside apps/backend, repo root logs/mail is ../../logs/mail
  const cwd = process.cwd()
  if (cwd.replace(/\\/g, "/").endsWith("apps/backend")) {
    return resolve(cwd, "../../logs/mail")
  }
  return resolve(cwd, "logs/mail")
}

export function buildSmtpConfigFromEnv(
  env: Record<string, string | undefined> = process.env
): SmtpConfig | null {
  const host = env.SMTP_HOST?.trim()
  if (!host) return null
  const port = Number.parseInt(env.SMTP_PORT || "587", 10)
  const secure = env.SMTP_SECURE === "true" || port === 465
  return {
    host,
    port: Number.isFinite(port) && port > 0 ? port : 587,
    secure,
    user: env.SMTP_USER?.trim() || undefined,
    pass: env.SMTP_PASS?.trim() || undefined,
    from: env.SMTP_FROM?.trim() || "orders@podstore.local",
  }
}

class MailNotificationProviderService extends AbstractNotificationProviderService {
  static identifier = "pod-mail"

  protected logger_?: Logger
  protected options_: MailNotificationOptions

  constructor(deps: InjectedDependencies, options: MailNotificationOptions = {}) {
    super()
    this.logger_ = deps?.logger
    this.options_ = options
  }

  async send(
    notification: ProviderSendNotificationDTO
  ): Promise<ProviderSendNotificationResultsDTO> {
    const data = (notification.data || {}) as Record<string, unknown>
    let html = typeof data.html === "string" ? data.html : ""
    let subject =
      typeof data.subject === "string" && data.subject.trim()
        ? data.subject.trim()
        : `Notification: ${notification.template}`

    if (!html && notification.template === "order-placed" && data.order) {
      const orderData = data.order as OrderConfirmationData
      html = renderOrderConfirmationEmailHtml(orderData)
      subject = `Order #${String(orderData.order_number).replace(/^#/, "")} confirmed - ${orderData.store_name}`
    }

    if (!html) {
      html = `<!DOCTYPE html><html lang="en"><body><h1>${subject}</h1><p>Recipient: ${notification.to}</p></body></html>`
    }

    const text =
      typeof data.text === "string" && data.text.trim() ? data.text.trim() : htmlToText(html)
    const headers = pickExtraHeaders(data.headers)
    const inlineImages = pickInlineImages(data.inline_images)

    const smtp = this.options_.smtp ?? buildSmtpConfigFromEnv()
    const isProd = process.env.NODE_ENV === "production"

    // In development (or whenever SMTP is not configured), write .html files to logs/mail/
    let writtenPath: string | null = null
    if (!isProd || !smtp) {
      const dir = resolveMailLogDir(this.options_.mailLogDir)
      mkdirSync(dir, { recursive: true })
      const orderRef =
        typeof data.order_number === "string"
          ? `order-${data.order_number}`
          : typeof data.order_id === "string"
            ? data.order_id
            : notification.template
      const base = `${Date.now()}-${safeFileSlug(orderRef)}`
      const viewable = inlineImagesAsDataUris(html, inlineImages)
      // The name is kept unless another message took it in the same millisecond.
      for (let attempt = 0; writtenPath === null; attempt += 1) {
        const candidate = join(dir, `${base}${attempt > 0 ? `-${attempt}` : ""}.html`)
        try {
          writeFileSync(candidate, viewable, { encoding: "utf8", flag: "wx" })
          writtenPath = candidate
        } catch (err) {
          if ((err as { code?: string }).code !== "EEXIST" || attempt >= 1000) throw err
        }
      }
      // Beside it, the exact message an SMTP server would get: headers, text part and images.
      writeFileSync(
        writtenPath.replace(/\.html$/, ".eml"),
        buildMimeMessage({
          from: notification.from || this.options_.defaultFrom || smtp?.from || "orders@podstore.local",
          to: notification.to,
          subject,
          html,
          text,
          headers,
          inlineImages,
          messageId: `<${Date.now()}@podstore.local>`,
        }),
        "utf8"
      )
      this.logger_?.info(`[pod-mail] Wrote email to ${writtenPath} (to=${notification.to})`)
    }

    if (smtp) {
      const sent = await sendViaSmtp(smtp, {
        to: notification.to,
        subject,
        html,
        text,
        headers,
        inlineImages,
        from: notification.from || this.options_.defaultFrom || smtp.from,
      })
      return { id: sent.messageId }
    }

    return {
      id: writtenPath || `local-mail-${Date.now()}`,
    }
  }
}

export default MailNotificationProviderService
