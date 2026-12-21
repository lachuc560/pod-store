import type { MedusaRequest, MedusaResponse, MedusaStoreRequest } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { graphAllPaged, type QueryGraphLike } from "../../../../lib/pagination"

interface SitemapProductRow {
  id: string
  handle: string
  status: string
  updated_at?: string | Date | null
  created_at?: string | Date | null
  sales_channels?: Array<{ id: string }>
  pod_template?: {
    product_type?: string | null
  } | null
}

function isInAllowedSalesChannels(
  productSalesChannels: Array<{ id: string }> | undefined,
  allowedChannelIds: string[] | undefined
): boolean {
  if (!allowedChannelIds) return true
  if (allowedChannelIds.length === 0) return false
  const allowed = new Set(allowedChannelIds)
  return (productSalesChannels || []).some((sc) => allowed.has(sc.id))
}

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const storeReq = req as MedusaStoreRequest
  const allowedChannelIds = storeReq.publishable_key_context?.sales_channel_ids
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike

  const rows = await graphAllPaged<SitemapProductRow>(
    query,
    "product",
    [
      "id",
      "handle",
      "status",
      "updated_at",
      "created_at",
      "sales_channels.id",
      "pod_template.product_type",
    ],
    { status: "published" }
  )

  const products = rows
    .filter(
      (row) =>
        row.status === "published" &&
        Boolean(row.id) &&
        Boolean(row.handle) &&
        isInAllowedSalesChannels(row.sales_channels, allowedChannelIds)
    )
    .map((row) => {
      const ts = row.updated_at || row.created_at
      const iso = ts ? new Date(ts).toISOString() : new Date().toISOString()
      return {
        id: row.id,
        handle: row.handle,
        product_type: row.pod_template?.product_type || null,
        updated_at: iso,
      }
    })
    .sort((a, b) => a.handle.localeCompare(b.handle))

  res.status(200).json({
    products,
    total: products.length,
    generated_at: new Date().toISOString(),
  })
}
