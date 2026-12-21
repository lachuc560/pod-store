/**
 * Next.js server startup hook: enforces production origin safety (`STORE_URL` must be
 * present and https:// unless the domain is localhost) before accepting traffic (Item 8 / N15).
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { assertStorefrontOriginConfig } = await import("@/lib/api-guard")
    assertStorefrontOriginConfig(process.env)
  }
}
