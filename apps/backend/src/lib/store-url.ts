/**
 * Public storefront origin for links in emails. `STORE_URL` alone is a valid production
 * configuration (startup-config accepts either), so every email link must honour both.
 */
export function resolveStoreUrl(env: Record<string, string | undefined> = process.env): string {
  const raw = env.STOREFRONT_URL?.trim() || env.STORE_URL?.trim() || ""
  if (!raw) {
    if ((env.NODE_ENV || "").trim().toLowerCase() === "production") {
      throw new Error("STOREFRONT_URL or STORE_URL is required to build email links.")
    }
    return "http://localhost:58000"
  }
  return raw.replace(/\/+$/, "")
}

export function resolveStoreName(env: Record<string, string | undefined> = process.env): string {
  return env.STORE_NAME?.trim() || "POD Store"
}
