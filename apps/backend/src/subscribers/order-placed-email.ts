import { errorMessage } from "../lib/error-message"
import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { sendOrderConfirmationEmailOnce } from "../lib/order-confirmation-builder"

export default async function orderPlacedEmailHandler({
  event: { data },
  container,
}: SubscriberArgs<{ id: string }>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  if (!data?.id) return
  try {
    await sendOrderConfirmationEmailOnce(container, data.id)
  } catch (err) {
    logger.error(
      `[order-placed-email] Failed to send confirmation email for ${data.id}: ${
        errorMessage(err)
      }`
    )
  }
}

export const config: SubscriberConfig = {
  event: "order.placed",
}
