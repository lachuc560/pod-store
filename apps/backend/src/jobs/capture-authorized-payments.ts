import { errorMessage } from "../lib/error-message"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { captureAuthorizedPayments } from "../lib/capture-payments"

/** Safety net for the order.placed subscriber: retries captures that failed or never ran. */
export default async function captureAuthorizedPaymentsJob(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    await captureAuthorizedPayments(container, { logger })
  } catch (err) {
    logger.error(
      `[capture-payments] job failed: ${errorMessage(err)}`
    )
  }
}

export const config = {
  name: "capture-authorized-payments",
  schedule: "*/2 * * * *",
}
