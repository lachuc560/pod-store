import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { reconcileSearchIndex } from "../lib/search-index"

export default async function reconcileSearchIndexJob(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const counts = await reconcileSearchIndex(container)
  logger.info(
    `Meilisearch reconcile complete: missing=${counts.missing} stale=${counts.stale} orphaned=${counts.orphaned}`
  )
  return counts
}

export const config = {
  name: "reconcile-search-index",
  schedule: "*/15 * * * *",
}
