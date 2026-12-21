import { errorMessage } from "../lib/error-message"
import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { processShippedEmailOutbox } from "../modules/fulfil/workflow"

export const REVIEW_INVITE_REQUEST_ENQUEUED_EVENT = "pod.review_invite_request.enqueued"

/**
 * N18: Worker subscriber awakened when a neutral `review_invite_request` row is durably
 * written to `fulfil_email_outbox`. Processes pending outbox rows in the worker process.
 * If the worker is killed before handling this event, `process-email-outbox` cron sweeps
 * the durable outbox row cleanly on restart.
 */
export default async function reviewInviteOutboxSubscriber({
  container,
}: SubscriberArgs<{ outbox_id?: string }>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    await processShippedEmailOutbox(container)
  } catch (err) {
    logger.error(
      `[review-invite-outbox] worker run failed: ${errorMessage(err)}`
    )
  }
}

export const config: SubscriberConfig = {
  event: REVIEW_INVITE_REQUEST_ENQUEUED_EVENT,
}
