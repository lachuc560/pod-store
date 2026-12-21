export const WISHLIST_STORAGE_KEY = "pod_store_wishlist"
export const WISHLIST_SYNC_EVENT = "pod-wishlist-updated"
export const MAX_WISHLIST_ITEMS = 100

const SAFE_PRODUCT_ID_RE = /^[a-zA-Z0-9_-]{4,80}$/

export function normalizeWishlistIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== "string") continue
    const trimmed = item.trim()
    if (!trimmed || !SAFE_PRODUCT_ID_RE.test(trimmed) || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
    if (out.length >= MAX_WISHLIST_ITEMS) break
  }
  return out
}

/**
 * Pure merge for guest (localStorage) + signed-in account wishlist IDs.
 * Keeps existing account items first, appends newly saved guest items without duplicates.
 */
export function mergeWishlistIds(remoteIds: readonly string[], localIds: readonly string[]): string[] {
  return normalizeWishlistIds([...remoteIds, ...localIds])
}

export function readLocalWishlistIds(): string[] {
  if (typeof window === "undefined") return []
  try {
    const raw = window.localStorage.getItem(WISHLIST_STORAGE_KEY)
    if (!raw) return []
    return normalizeWishlistIds(JSON.parse(raw))
  } catch {
    return []
  }
}

export function writeLocalWishlistIds(ids: readonly string[]): string[] {
  const normalized = normalizeWishlistIds(ids)
  if (typeof window === "undefined") return normalized
  try {
    window.localStorage.setItem(WISHLIST_STORAGE_KEY, JSON.stringify(normalized))
    window.dispatchEvent(new CustomEvent(WISHLIST_SYNC_EVENT, { detail: { ids: normalized } }))
  } catch {
    // Ignore private browsing storage errors
  }
  return normalized
}

export function toggleLocalWishlistId(productId: string): { ids: string[]; saved: boolean } {
  const current = readLocalWishlistIds()
  const exists = current.includes(productId)
  const next = exists ? current.filter((id) => id !== productId) : [...current, productId]
  const written = writeLocalWishlistIds(next)
  return { ids: written, saved: written.includes(productId) }
}
