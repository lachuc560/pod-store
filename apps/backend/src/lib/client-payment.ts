import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { QueryGraphLike } from "./pagination"
import {
  getStripePublishableKey,
  PAYPAL_PROVIDER_ID,
  STRIPE_PROVIDER_ID,
} from "./payment-config"

/** What the shopper's browser needs to finish paying, and nothing else from the session. */
export type ClientPayment =
  | { provider: "stripe"; client_secret: string; publishable_key: string }
  | { provider: "paypal"; approve_url: string }

const PAYPAL_HOST_RE = /^https:\/\/(www\.)?(sandbox\.)?paypal\.com\//i
const LOOPBACK_RE = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i

export function toClientPayment(
  providerId: string,
  data: Record<string, unknown> | null | undefined,
  env: Record<string, string | undefined> = process.env
): ClientPayment | null {
  if (providerId === STRIPE_PROVIDER_ID) {
    const secret = typeof data?.client_secret === "string" ? data.client_secret : ""
    const publishableKey = getStripePublishableKey(env)
    if (!secret || !publishableKey) return null
    return { provider: "stripe", client_secret: secret, publishable_key: publishableKey }
  }
  if (providerId === PAYPAL_PROVIDER_ID) {
    const url = typeof data?.approve_url === "string" ? data.approve_url : ""
    const allowLoopback = String(env.NODE_ENV || "").toLowerCase() !== "production"
    if (PAYPAL_HOST_RE.test(url) || (allowLoopback && LOOPBACK_RE.test(url))) {
      return { provider: "paypal", approve_url: url }
    }
  }
  return null
}

export async function loadClientPayment(
  container: Pick<MedusaContainer, "resolve">,
  paymentSessionId: string
): Promise<ClientPayment | null> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
  const { data } = await query.graph({
    entity: "payment_session",
    fields: ["id", "provider_id", "data"],
    filters: { id: paymentSessionId },
  })
  const row = (data as Array<{ provider_id: string; data?: Record<string, unknown> | null }>)[0]
  return row ? toClientPayment(row.provider_id, row.data) : null
}
