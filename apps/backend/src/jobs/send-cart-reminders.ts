import { errorMessage } from "../lib/error-message"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { sendDueCartReminders } from "../lib/cart-reminder"

export default async function sendCartRemindersJob(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const res = await sendDueCartReminders(container)
    if (res.blocked) logger.warn(`[cart-reminder] not sending: ${res.blocked}`)
    else if (res.sent + res.failed + res.skipped > 0) {
      logger.info(`[cart-reminder] sent=${res.sent} failed=${res.failed} skipped=${res.skipped}`)
    }
  } catch (err) {
    logger.error(`[cart-reminder] failed: ${errorMessage(err)}`)
  }
}

export const config = {
  name: "send-cart-reminders",
  schedule: "*/5 * * * *",
}
