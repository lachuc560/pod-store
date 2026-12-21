import { errorMessage } from "../lib/error-message"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { sendPendingWelcomeEmails } from "../lib/newsletter"

export default async function sendNewsletterWelcomeJob(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const res = await sendPendingWelcomeEmails(container)
    if (res.blocked) logger.warn(`[newsletter-welcome] not sending: ${res.blocked}`)
    else if (res.sent + res.failed > 0) {
      logger.info(`[newsletter-welcome] sent=${res.sent} failed=${res.failed}`)
    }
  } catch (err) {
    logger.error(`[newsletter-welcome] failed: ${errorMessage(err)}`)
  }
}

export const config = {
  name: "send-newsletter-welcome",
  schedule: "*/1 * * * *",
}
