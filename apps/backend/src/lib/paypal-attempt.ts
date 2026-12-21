import type { MedusaContainer } from "@medusajs/framework/types"
import { PaymentSessionStatus } from "@medusajs/framework/utils"
import PayPalPaymentProviderService, {
  type PayPalPaymentOptions,
} from "../modules/payment-paypal/service"
import { totalsChangedForReview } from "./checkout-helpers"
import { buildPaymentProvidersConfig, PAYPAL_PROVIDER_ID } from "./payment-config"
import { resolvePgConnectionOptional } from "./upload-attachments"

/**
 * PayPal takes the money while the order is being created. If its answer gets lost, the shopper
 * may try again, and a second PayPal payment would charge them twice. So the attempt is written
 * down first, and a new payment is refused until PayPal says what happened to the old one.
 */

/** How long a capture that PayPal does not show yet may still turn up. */
export const PAYPAL_UNCLEAR_MS = 2 * 60 * 1000

export type EarlierPayPalPayment = "none" | "taken" | "unclear"

export const PAYMENT_UNCLEAR_MESSAGE =
  "PayPal has not confirmed your payment yet. Wait a minute, then place your order again. You will not be charged twice."

type Scope = Pick<MedusaContainer, "resolve">

export async function markPayPalAttempt(container: Scope, sessionId: string, at: Date | null): Promise<void> {
  const pg = resolvePgConnectionOptional(container)
  if (!pg) return
  await pg.raw(
    `update "payment_session"
        set "metadata" = (coalesce("metadata", '{}'::jsonb) - 'capture_attempted_at') || ?::jsonb, "updated_at" = now()
      where "id" = ? and "provider_id" = ?`,
    [JSON.stringify(at ? { capture_attempted_at: at.toISOString() } : {}), sessionId, PAYPAL_PROVIDER_ID]
  )
}

/** PayPal's live answer for one session. Throws when PayPal cannot be reached. */
async function readPayPalStatus(data: Record<string, unknown>): Promise<string> {
  const options = buildPaymentProvidersConfig(process.env).find((p) => p.id === "paypal")?.options
  if (!options) throw new Error("PayPal is not configured.")
  const provider = new PayPalPaymentProviderService({}, options as unknown as PayPalPaymentOptions)
  return (await provider.getPaymentStatus({ data })).status
}

export async function checkEarlierPayPalPayment(
  container: Scope,
  input: { cartId: string; total: number; nowMs?: number },
  readStatus: (data: Record<string, unknown>) => Promise<string> = readPayPalStatus
): Promise<EarlierPayPalPayment> {
  const pg = resolvePgConnectionOptional(container)
  if (!pg) return "none"
  const res = await pg.raw(
    `select s."data", s."amount", s."metadata"->>'capture_attempted_at' as attempted_at
       from "cart_payment_collection" l
       join "payment_session" s on s."payment_collection_id" = l."payment_collection_id"
      where l."cart_id" = ? and l."deleted_at" is null and s."deleted_at" is null
        and s."provider_id" = ? and s."metadata"->>'capture_attempted_at' is not null
      order by s."created_at" desc limit 1`,
    [input.cartId, PAYPAL_PROVIDER_ID]
  )
  const row = res.rows?.[0]
  if (!row) return "none"
  let status: string
  try {
    status = await readStatus((row.data || {}) as Record<string, unknown>)
  } catch {
    return "unclear"
  }
  const sameTotal = !totalsChangedForReview(Number(row.amount), input.total)
  if (status === PaymentSessionStatus.CAPTURED) {
    // A different total means the cart changed since: replacing the session refunds the old money.
    return sameTotal ? "taken" : "none"
  }
  if (status === PaymentSessionStatus.PENDING_AUTHORIZATION) return sameTotal ? "taken" : "unclear"
  const age = (input.nowMs ?? Date.now()) - Date.parse(String(row.attempted_at))
  return age < PAYPAL_UNCLEAR_MS ? "unclear" : "none"
}

/** True when the order failed because PayPal's answer is unknown, not because it said no. */
export function isPayPalUnclearMessage(message: string): boolean {
  return /Could not (confirm the PayPal payment|read the PayPal order)\./.test(message)
}

/** PayPal turned a pending payment down. Unlocks cancelling the order it belongs to. */
export async function markPayPalSessionDenied(container: Scope, sessionId: string): Promise<void> {
  const pg = resolvePgConnectionOptional(container)
  if (!pg) return
  await pg.raw(
    `update "payment_session" set "status" = 'error', "updated_at" = now()
      where "id" = ? and "provider_id" = ? and "status" = 'pending_authorization'`,
    [sessionId, PAYPAL_PROVIDER_ID]
  )
}
