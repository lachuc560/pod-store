import { errorMessage } from "../lib/error-message"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { retryPendingPostOrderTasks } from "../lib/post-order-tasks"

export default async function retryPostOrderTasksJob(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const summary = await retryPendingPostOrderTasks(container, { logger })
    if (summary.processed > 0) {
      logger.info(
        `[retry-post-order-tasks] processed=${summary.processed} completed=${summary.completed} pending=${summary.pending} failed=${summary.failed}`
      )
    }
  } catch (err) {
    logger.error(
      `[retry-post-order-tasks] failed: ${errorMessage(err)}`
    )
  }
}

export const config = {
  name: "retry-post-order-tasks",
  schedule: "*/1 * * * *",
}
