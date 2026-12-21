import { errorMessage } from "./error-message"
import { resolveStoreUrl } from "./store-url"

export interface RevalidateLogger {
  info?: (msg: string) => void
  warn?: (msg: string) => void
}

/**
 * Triggers Next.js tag-based cache revalidation on the storefront.
 * Requires REVALIDATE_SECRET in env; skips cleanly with a warning if unset
 * or if the storefront is unreachable so backend writes never fail.
 */
export async function revalidateStorefrontTags(
  tags: string[],
  logger?: RevalidateLogger,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch
): Promise<{ ok: boolean; revalidated: string[]; skipped?: boolean }> {
  const uniqueTags = [...new Set(tags.map((t) => t.trim()).filter(Boolean))]
  if (uniqueTags.length === 0) {
    return { ok: true, revalidated: [], skipped: true }
  }

  const secret = env.REVALIDATE_SECRET?.trim()
  if (!secret) {
    logger?.warn?.("Storefront revalidation skipped: REVALIDATE_SECRET is not set.")
    return { ok: false, revalidated: [], skipped: true }
  }

  const storefrontUrl = resolveStoreUrl(env)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5000)

  try {
    const res = await fetchImpl(`${storefrontUrl}/api/revalidate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: storefrontUrl,
        "x-revalidate-secret": secret,
      },
      body: JSON.stringify({ tags: uniqueTags }),
      signal: controller.signal,
    })

    if (!res.ok) {
      logger?.warn?.(
        `Storefront revalidation returned HTTP ${res.status} for tags: ${uniqueTags.join(", ")}`
      )
      return { ok: false, revalidated: [] }
    }

    logger?.info?.(`Revalidated storefront tags: ${uniqueTags.join(", ")}`)
    return { ok: true, revalidated: uniqueTags }
  } catch (err) {
    logger?.warn?.(
      `Storefront revalidation request failed: ${errorMessage(err)}`
    )
    return { ok: false, revalidated: [] }
  } finally {
    clearTimeout(timer)
  }
}
