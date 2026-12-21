import { errorMessage } from "../lib/error-message"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { processShippedEmailOutbox } from "../modules/fulfil/workflow"

/**
 * N18: Runs the durable email outbox worker every minute so `review_invite_request`
 * and shipped email outbox rows are processed reliably across restarts.
 */
export default async function processEmailOutboxJob(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const res = await processShippedEmailOutbox(container)
    if (res.processed > 0 || res.stuckFlagged > 0) {
      logger.info(
        `[process-email-outbox] processed=${res.processed} sent=${res.sent} failed=${res.failed} stuck=${res.stuckFlagged}`
      )
    }
  } catch (err) {
    logger.error(
      `[process-email-outbox] failed: ${errorMessage(err)}`
    )
  }
}

export const config = {
  name: "process-email-outbox",
  schedule: "*/1 * * * *",
}
