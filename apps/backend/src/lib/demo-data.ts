export const DEMO_DATA_TABLES = [
  "pod_review",
  "pod_review_photo",
  "pod_review_helpful_vote",
  "pod_storefront_event",
  "pod_product_order_counter",
] as const

export type DemoDataTableName = (typeof DEMO_DATA_TABLES)[number]

/**
 * Storefront queries include `is_demo = true` rows only when `DEMO_DATA=1`
 * and the process is NOT running in production.
 */
export function isDemoDataEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  const nodeEnv = typeof env.NODE_ENV === "string" ? env.NODE_ENV.trim().toLowerCase() : ""
  if (nodeEnv === "production") {
    return false
  }
  const raw = typeof env.DEMO_DATA === "string" ? env.DEMO_DATA.trim() : ""
  return raw === "1"
}
