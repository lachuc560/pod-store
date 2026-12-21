import { errorMessage } from "../lib/error-message"
import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { queryOrderById } from "../lib/order-confirmation-builder"
import type { QueryGraphLike } from "../lib/pagination"
import { isLocalManualTestAllowed, isProductionEnv } from "../lib/payment-config"
import { runOrderFulfilment } from "../modules/fulfil/workflow"

interface PaymentOrOrderEventData {
  id?: string
  order_id?: string
}

async function resolveOrderIdFromPaymentId(
  container: SubscriberArgs["container"],
  paymentId: string
): Promise<string | undefined> {
  try {
    const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
    const { data } = await query.graph({
      entity: "payment",
      fields: ["id", "payment_collection.order.id"],
      filters: { id: paymentId },
    })
    const row = (data as Array<{ payment_collection?: { order?: { id?: string } | null } | null }>)[0]
    return row?.payment_collection?.order?.id || undefined
  } catch {
    return undefined
  }
}

export default async function paymentCapturedFulfilHandler({
  event: { name, data },
  container,
}: SubscriberArgs<PaymentOrOrderEventData>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  let orderId: string | undefined =
    name === "order.placed" ? data?.id : data?.order_id || undefined

  if (!orderId && name === "payment.captured" && data?.id) {
    orderId = await resolveOrderIdFromPaymentId(container, data.id)
  }

  if (!orderId) return

  try {
    let bypassCancellationWindow = false
    if (!isProductionEnv(process.env) || isLocalManualTestAllowed(process.env)) {
      const orderRow = await queryOrderById(container, orderId)
      const providerIds = (orderRow?.payment_collections || []).flatMap((c) => [
        ...(c.payments || []).map((p) => String(p.provider_id || "")),
        ...(c.payment_sessions || []).map((s) => String(s.provider_id || "")),
      ])
      if (providerIds.some((pid) => pid.includes("manual-test"))) {
        bypassCancellationWindow = true
      }
    }

    const res = await runOrderFulfilment(container, orderId, {
      bypassCancellationWindow,
    })
    logger.info(
      `[fulfil-subscriber] Event ${name} processed order ${orderId}: status=${res.status} requests=${res.requestCount} submitted=${res.submittedCount} failed=${res.failedCount}`
    )
  } catch (err) {
    logger.error(
      `[fulfil-subscriber] Failed to run fulfillment for ${orderId} on ${name}: ${
        errorMessage(err)
      }`
    )
  }
}

export const config: SubscriberConfig = {
  event: ["payment.captured", "order.placed", "pod.fulfil.requested"],
}
