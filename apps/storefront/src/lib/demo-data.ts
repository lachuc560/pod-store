const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"])

function isLocalOrigin(origin?: string | null): boolean {
  if (!origin) return false
  try {
    const host = new URL(origin).hostname.toLowerCase()
    return LOCAL_HOSTS.has(host)
  } catch {
    return false
  }
}

/**
 * Shows the fixed `Demo data` footer pill only when `DEMO_DATA=1` on a development
 * machine (either non-production NODE_ENV or a local development server origin).
 * Always absent when `DEMO_DATA` is not `1` or in production on a non-local host.
 */
export function shouldShowDemoDataPill(
  env: Record<string, string | undefined> = process.env,
  origin?: string | null
): boolean {
  const raw = typeof env.DEMO_DATA === "string" ? env.DEMO_DATA.trim() : ""
  if (raw !== "1") return false
  const nodeEnv = typeof env.NODE_ENV === "string" ? env.NODE_ENV.trim().toLowerCase() : ""
  if (nodeEnv !== "production") return true
  return isLocalOrigin(origin ?? env.STOREFRONT_URL ?? env.NEXT_PUBLIC_STORE_URL ?? "http://localhost:58000")
}
