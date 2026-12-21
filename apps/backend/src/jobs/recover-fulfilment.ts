import { errorMessage } from "../lib/error-message"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { recoverStuckFulfilment } from "../modules/fulfil/workflow"

/**
 * Item 5 (R14): Recovery job every 5 minutes.
 * - Recovers requests stuck in `submitting` for > 10 minutes via `findByIdempotencyKey`
 * - Resumes `scheduled` requests whose cancellation window has elapsed and `pending` requests
 * - Picks up paid orders missing a `FulfilOrderState` row
 * - Retries pending shipped email outbox rows
 */
export default async function recoverFulfilmentJob(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const summary = await recoverStuckFulfilment(container)
    if (
      summary.stuckSubmittingRecovered > 0 ||
      summary.scheduledResumed > 0 ||
      summary.pendingResumed > 0 ||
      summary.missingOrdersRecovered > 0 ||
      summary.emailsSent > 0
    ) {
      logger.info(
        `[recover-fulfilment] stuck=${summary.stuckSubmittingRecovered} scheduled=${summary.scheduledResumed} pending=${summary.pendingResumed} missing_orders=${summary.missingOrdersRecovered} emails=${summary.emailsSent}`
      )
    }
    return summary
  } catch (err) {
    logger.error(
      `[recover-fulfilment] Job failed: ${errorMessage(err)}`
    )
    return {
      stuckSubmittingRecovered: 0,
      scheduledResumed: 0,
      pendingResumed: 0,
      missingOrdersRecovered: 0,
      emailsSent: 0,
    }
  }
}

export const config = {
  name: "recover-fulfilment",
  schedule: "*/5 * * * *",
}
