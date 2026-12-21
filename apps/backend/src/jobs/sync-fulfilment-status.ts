import { errorMessage } from "../lib/error-message"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { syncOpenFulfilmentRequests } from "../modules/fulfil/workflow"

export default async function syncFulfilmentStatusJob(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const summary = await syncOpenFulfilmentRequests(container)
    if (summary.polled > 0 || summary.errors > 0 || summary.rejectedTransitions > 0) {
      logger.info(
        `[sync-fulfilment-status] polled=${summary.polled} updated=${summary.updated} shipped_emails=${summary.shippedEmailsSent} errors=${summary.errors} rejected_transitions=${summary.rejectedTransitions}`
      )
    }
    return summary
  } catch (err) {
    logger.error(
      `[sync-fulfilment-status] Job failed: ${errorMessage(err)}`
    )
    return { polled: 0, updated: 0, shippedEmailsSent: 0 }
  }
}

export const config = {
  name: "sync-fulfilment-status",
  schedule: "*/5 * * * *",
}
