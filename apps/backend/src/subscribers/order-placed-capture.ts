import { errorMessage } from "../lib/error-message"
import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { captureAuthorizedPayments } from "../lib/capture-payments"

/** Takes the authorised card payment as soon as its order exists. */
export default async function orderPlacedCaptureHandler({
  event: { data },
  container,
}: SubscriberArgs<{ id: string }>) {
  if (!data?.id) return
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    await captureAuthorizedPayments(container, { orderId: data.id, logger })
  } catch (err) {
    logger.error(
      `[capture-payments] order.placed handler failed order=${data.id}: ${
        errorMessage(err)
      }`
    )
  }
}

export const config: SubscriberConfig = {
  event: "order.placed",
}
