import { errorMessage } from "../lib/error-message"
import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { deleteSearchDocuments } from "../lib/meilisearch"
import { graphAllPaged, type QueryGraphLike } from "../lib/pagination"
import { syncProductsInSearch } from "../lib/search-index"
import { revalidateStorefrontTags } from "../lib/storefront-revalidate"

interface ProductEventPayload {
  id?: string
  ids?: string[]
}

function extractIds(data: ProductEventPayload | ProductEventPayload[]): string[] {
  const items = Array.isArray(data) ? data : [data]
  const ids: string[] = []
  for (const item of items) {
    if (typeof item?.id === "string" && item.id) {
      ids.push(item.id)
    }
    if (Array.isArray(item?.ids)) {
      for (const id of item.ids) {
        if (typeof id === "string" && id) ids.push(id)
      }
    }
  }
  return [...new Set(ids)]
}

export default async function productSearchSyncHandler({
  event,
  container,
}: SubscriberArgs<ProductEventPayload | ProductEventPayload[]>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const ids = extractIds(event.data)
  if (ids.length === 0) return

  try {
    if (event.name === "product.deleted") {
      await deleteSearchDocuments(ids)
      logger.info(`Meilisearch subscriber removed ${ids.length} deleted product(s)`)
      await revalidateStorefrontTags(["catalog", "listings", "products", "sitemap"], logger)
      return
    }
    const { indexed, removed } = await syncProductsInSearch(container, ids)
    logger.info(
      `Meilisearch subscriber synced ${ids.length} product(s) on ${event.name}: indexed=${indexed} removed=${removed}`
    )

    const tags = ["catalog", "listings", "products", "sitemap"]
    try {
      const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
      const rows = await graphAllPaged<{
        id: string
        handle?: string | null
        pod_template?: { product_type?: string | null } | null
      }>(query, "product", ["id", "handle", "pod_template.product_type"], { id: ids })
      for (const row of rows) {
        if (row.handle) tags.push(`product:${row.handle}`)
        if (row.pod_template?.product_type) {
          tags.push(`category:${row.pod_template.product_type}`)
        }
      }
    } catch {
      // Base tags still invalidate product and listing caches
    }
    await revalidateStorefrontTags(tags, logger)
  } catch (err) {
    logger.error(
      `Meilisearch subscriber failed on ${event.name}: ${
        errorMessage(err)
      }`
    )
    throw err
  }
}

export const config: SubscriberConfig = {
  event: ["product.created", "product.updated", "product.deleted"],
}
