import type { MedusaContainer } from "@medusajs/framework/types"
import { errorMessage } from "./error-message"
import { resolvePgConnectionOptional } from "./upload-attachments"

/**
 * Cards are only authorised while the shopper checks out. The money is taken here, once
 * the order exists. State comes from the payment tables, not from a task list, so a crash
 * between "order created" and "payment captured" heals itself on the next run.
 *
 * Medusa writes its capture row before it calls the provider. A crash in between leaves a full
 * capture row on a payment that was never marked captured, and Medusa then refuses every retry.
 * Such a row is removed once it is clearly abandoned; asking the provider again is safe because
 * it reports a payment that already succeeded instead of charging twice.
 */

/** Longer than any provider call, so a capture that is still running is never disturbed. */
export const STALE_CAPTURE_MINUTES = 5

export const CAPTURE_LOOKBACK_DAYS = 7
export const CAPTURE_BATCH_SIZE = 50

export interface CapturablePayment {
  payment_id: string
  order_id: string
  provider_id: string
  authorized_at: string | Date
  stale_capture?: boolean
}

export interface CaptureRunResult {
  found: number
  captured: number
  failed: Array<{ payment_id: string; order_id: string; error: string }>
}

interface CaptureLogger {
  info?: (msg: string) => void
  error?: (msg: string) => void
}

/** Authorised payments on live orders that nobody captured, cancelled or refunded yet. */
export async function listCapturablePayments(
  container: Pick<MedusaContainer, "resolve">,
  filter: { orderId?: string; limit?: number } = {}
): Promise<CapturablePayment[]> {
  const pg = resolvePgConnectionOptional(container)
  if (!pg) return []
  const res = await pg.raw(
    `select p."id" as payment_id, o."id" as order_id, p."provider_id", p."created_at" as authorized_at,
            cap."amount" is not null as stale_capture
       from "payment" p
       join "order_payment_collection" opc
         on opc."payment_collection_id" = p."payment_collection_id" and opc."deleted_at" is null
       join "order" o on o."id" = opc."order_id" and o."deleted_at" is null
       left join lateral (
         select sum(c."amount") as amount, max(c."updated_at") as last_at
           from "capture" c where c."payment_id" = p."id" and c."deleted_at" is null
       ) cap on true
      where p."deleted_at" is null
        and p."captured_at" is null
        and (cap."amount" is null
          or (cap."amount" >= p."amount" and cap."last_at" < now() - (? * interval '1 minute')))
        and p."canceled_at" is null
        and o."canceled_at" is null
        and o."status" <> 'canceled'
        and p."created_at" > now() - (? * interval '1 day')
        and (?::text is null or o."id" = ?::text)
      order by p."created_at" asc
      limit ?`,
    [
      STALE_CAPTURE_MINUTES,
      CAPTURE_LOOKBACK_DAYS,
      filter.orderId ?? null,
      filter.orderId ?? null,
      filter.limit ?? CAPTURE_BATCH_SIZE,
    ]
  )
  return (res.rows || []) as unknown as CapturablePayment[]
}

async function clearStaleCapture(
  container: Pick<MedusaContainer, "resolve">,
  paymentId: string
): Promise<void> {
  const pg = resolvePgConnectionOptional(container)
  await pg?.raw(
    `update "capture" c set "deleted_at" = now(), "updated_at" = now()
       from "payment" p
      where c."payment_id" = ? and p."id" = c."payment_id" and p."captured_at" is null
        and c."deleted_at" is null and c."updated_at" < now() - (? * interval '1 minute')`,
    [paymentId, STALE_CAPTURE_MINUTES]
  )
}

async function captureWithMedusa(
  container: Pick<MedusaContainer, "resolve">,
  paymentId: string
): Promise<void> {
  const { capturePaymentWorkflow } = await import("@medusajs/medusa/core-flows")
  await capturePaymentWorkflow(container as MedusaContainer).run({
    input: { payment_id: paymentId },
  })
}

export async function captureAuthorizedPayments(
  container: Pick<MedusaContainer, "resolve">,
  options: {
    orderId?: string
    logger?: CaptureLogger | null
    list?: typeof listCapturablePayments
    capture?: (paymentId: string) => Promise<void>
  } = {}
): Promise<CaptureRunResult> {
  const rows = await (options.list ?? listCapturablePayments)(container, {
    orderId: options.orderId,
  })
  const result: CaptureRunResult = { found: rows.length, captured: 0, failed: [] }
  for (const row of rows) {
    try {
      if (row.stale_capture) {
        options.logger?.info?.(
          `[capture-payments] retrying an interrupted capture payment=${row.payment_id} order=${row.order_id}`
        )
        await clearStaleCapture(container, row.payment_id)
      }
      await (options.capture ?? ((id: string) => captureWithMedusa(container, id)))(row.payment_id)
      result.captured += 1
      options.logger?.info?.(
        `[capture-payments] captured payment=${row.payment_id} order=${row.order_id}`
      )
    } catch (err) {
      const error = errorMessage(err).slice(0, 300)
      result.failed.push({ payment_id: row.payment_id, order_id: row.order_id, error })
      options.logger?.error?.(
        `[capture-payments] capture failed payment=${row.payment_id} order=${row.order_id} provider=${row.provider_id}: ${error}`
      )
    }
  }
  return result
}
