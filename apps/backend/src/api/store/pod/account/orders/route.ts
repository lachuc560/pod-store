import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  buildOrderTrackingPayload,
  queryOrdersByIds,
  type OrderGraphRow,
} from "../../../../../lib/order-confirmation-builder"
import {
  graphByIdsBatched,
  type QueryGraphLike,
} from "../../../../../lib/pagination"

export interface AccountOrderLineSummary {
  id: string
  product_id: string | null
  product_handle: string | null
  variant_id: string | null
  title: string
  variant_title: string | null
  quantity: number
  unit_price: number
  thumbnail: string | null
  is_personalised: boolean
  can_reorder: boolean
  personalisation_data: Record<string, unknown> | null
}

export interface AccountOrderSummary {
  id: string
  order_number: string
  placed_at: string
  currency: string
  total: number
  status_step: string
  status_label: string
  tracking: {
    carrier: string | null
    tracking_number: string
    tracking_url: string | null
  } | null
  shipments: Array<{
    parcel_index: number
    total_parcels: number
    status: string
    carrier: string | null
    tracking_number: string | null
    tracking_url: string | null
  }>
  items: AccountOrderLineSummary[]
}

interface OrderModuleListLike {
  listAndCountOrders: (
    filters: Record<string, unknown>,
    config?: {
      skip?: number
      take?: number
      order?: Record<string, "ASC" | "DESC">
      select?: string[]
    }
  ) => Promise<[Array<{ id: string; customer_id?: string | null; created_at?: string | Date | null }>, number]>
}

function isLinePersonalised(metadata?: Record<string, unknown> | null): boolean {
  if (!metadata || typeof metadata !== "object") return false
  return Boolean(metadata._template || metadata._data)
}

export async function listOrdersForCustomerId(
  scope: Pick<MedusaContainer, "resolve">,
  customerId: string,
  options: { page?: number; limit?: number } = {}
): Promise<{
  orders: AccountOrderSummary[]
  page: number
  limit: number
  total: number
  has_more: boolean
}> {
  const page = Number.isFinite(options.page) && (options.page ?? 1) >= 1 ? Math.floor(options.page!) : 1
  const limit =
    Number.isFinite(options.limit) && (options.limit ?? 20) >= 1
      ? Math.min(50, Math.floor(options.limit!))
      : 20
  const skip = (page - 1) * limit

  // Authorise and paginate strictly by customer_id in the database (never scan all orders, never match by email).
  const orderModule = scope.resolve(Modules.ORDER) as OrderModuleListLike
  const [pagedRows, total] = await orderModule.listAndCountOrders(
    { customer_id: customerId },
    {
      skip,
      take: limit,
      order: { created_at: "DESC" },
      select: ["id", "customer_id", "created_at"],
    }
  )

  const orderedIds = pagedRows
    .filter((row) => row.customer_id === customerId)
    .map((row) => row.id)

  if (orderedIds.length === 0) {
    return {
      orders: [],
      page,
      limit,
      total,
      has_more: false,
    }
  }

  // Batch fetch full order details in one query and preserve DB sort order.
  const fetchedOrders = await queryOrdersByIds(scope, orderedIds)
  const byId = new Map<string, OrderGraphRow>()
  for (const fullOrder of fetchedOrders) {
    if (fullOrder.customer_id !== customerId) continue
    byId.set(fullOrder.id, fullOrder)
  }

  const fullOrders: OrderGraphRow[] = []
  const productIds = new Set<string>()
  for (const id of orderedIds) {
    const fullOrder = byId.get(id)
    if (!fullOrder) continue
    fullOrders.push(fullOrder)
    for (const item of fullOrder.items || []) {
      if (typeof item.product_id === "string" && item.product_id.trim()) {
        productIds.add(item.product_id.trim())
      }
    }
  }

  const query = scope.resolve<QueryGraphLike>(ContainerRegistrationKeys.QUERY)
  const handleByProductId = new Map<string, string>()
  if (productIds.size > 0) {
    const products = await graphByIdsBatched<{ id: string; handle?: string | null }>(
      query,
      "product",
      ["id", "handle"],
      "id",
      [...productIds]
    )
    for (const prod of products) {
      if (prod.id && typeof prod.handle === "string" && prod.handle.trim()) {
        handleByProductId.set(prod.id, prod.handle.trim())
      }
    }
  }

  const orders: AccountOrderSummary[] = []
  for (const fullOrder of fullOrders) {
    const trackingPayload = await buildOrderTrackingPayload(scope, fullOrder)
    const rawItems = Array.isArray(fullOrder.items) ? fullOrder.items : []
    const items: AccountOrderLineSummary[] = rawItems.map((item) => {
      const meta = (item.metadata || null) as Record<string, unknown> | null
      const personalised = isLinePersonalised(meta)
      const variantId =
        typeof item.variant_id === "string" && item.variant_id.trim()
          ? item.variant_id.trim()
          : null
      const productId =
        typeof item.product_id === "string" && item.product_id.trim()
          ? item.product_id.trim()
          : null
      const productHandle = productId ? (handleByProductId.get(productId) ?? null) : null
      const personalisationData =
        personalised && meta && typeof meta._data === "object" && meta._data !== null
          ? (meta._data as Record<string, unknown>)
          : null
      return {
        id: item.id,
        product_id: productId,
        product_handle: productHandle,
        variant_id: variantId,
        title: item.title || "Order item",
        variant_title: item.variant_title || null,
        quantity: Number(item.quantity ?? 1),
        unit_price: Number(item.unit_price ?? 0),
        thumbnail: item.thumbnail || null,
        is_personalised: personalised,
        can_reorder: !personalised && Boolean(variantId),
        personalisation_data: personalisationData,
      }
    })

    orders.push({
      id: fullOrder.id,
      order_number: trackingPayload.order_number,
      placed_at: trackingPayload.placed_at,
      currency: trackingPayload.currency,
      total: trackingPayload.total,
      status_step: trackingPayload.status_step,
      status_label: trackingPayload.status_label,
      tracking: trackingPayload.tracking,
      shipments: trackingPayload.shipments.map((s) => ({
        parcel_index: s.parcel_index,
        total_parcels: s.total_parcels,
        status: s.status,
        carrier: s.carrier,
        tracking_number: s.tracking_number,
        tracking_url: s.tracking_url,
      })),
      items,
    })
  }

  return {
    orders,
    page,
    limit,
    total,
    has_more: skip + orders.length < total,
  }
}

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const customerId = req.auth_context?.actor_id
  if (!customerId) {
    res.status(401).json({ error: "Sign in to view your orders." })
    return
  }

  try {
    const customerService = req.scope.resolve(Modules.CUSTOMER) as {
      retrieveCustomer: (id: string) => Promise<{ id: string } | null>
    }
    const customer = await customerService.retrieveCustomer(customerId)
    if (!customer) {
      res.status(401).json({ error: "Customer account not found." })
      return
    }

    const rawPage = Number(req.query?.page ?? 1)
    const rawLimit = Number(req.query?.limit ?? 20)
    const result = await listOrdersForCustomerId(req.scope, customerId, {
      page: rawPage,
      limit: rawLimit,
    })

    res.setHeader("Cache-Control", "no-store")
    res.status(200).json(result)
  } catch {
    res.status(500).json({ error: "Could not load your order history right now." })
  }
}
