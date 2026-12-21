import { errorMessage } from "../lib/error-message"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { reconcileMissingPostOrderTasks } from "../lib/post-order-tasks"

export default async function reconcilePostOrderTasksJob(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const summary = await reconcileMissingPostOrderTasks(container, { logger })
    if (summary.orders_reconciled > 0 || summary.tasks_created > 0) {
      logger.info(
        `[reconcile-post-order-tasks] orders_reconciled=${summary.orders_reconciled} tasks_created=${summary.tasks_created} completed=${summary.tasks_completed} pending=${summary.tasks_pending} failed=${summary.tasks_failed}`
      )
    }
  } catch (err) {
    logger.error(
      `[reconcile-post-order-tasks] failed: ${errorMessage(err)}`
    )
  }
}

export const config = {
  name: "reconcile-post-order-tasks",
  schedule: "*/5 * * * *",
}
