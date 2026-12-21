import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { reindexAllPublishedProducts } from "../lib/search-index"

export default async function searchReindex({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const { indexed, skipped } = await reindexAllPublishedProducts(container)
  logger.info(`Meilisearch reindex complete: indexed=${indexed} skipped=${skipped}`)
  console.log(`REINDEX: indexed=${indexed} skipped=${skipped}`)
}
