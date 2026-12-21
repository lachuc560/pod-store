/**
 * Which reviews this browser has marked helpful. The server already refuses a second vote; this
 * only remembers our own votes locally so the button stays pressed after a reload. It is never
 * sent anywhere and there is no server lookup of who voted.
 */

export const HELPFUL_VOTES_STORAGE_KEY = "pod_helpful_votes"
export const HELPFUL_VOTES_EVENT = "pod-helpful-votes-updated"
const MAX_REMEMBERED = 500
const SAFE_REVIEW_ID = /^[a-zA-Z0-9_-]{4,80}$/

interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null
  } catch {
    return null
  }
}

/** Parse the stored list, dropping anything that is not a plausible review id. */
export function parseVotedIds(raw: string | null): string[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return [...new Set(parsed.filter((x): x is string => typeof x === "string" && SAFE_REVIEW_ID.test(x)))]
  } catch {
    return []
  }
}

export function readVotedReviewIds(storage: StorageLike | null = defaultStorage()): Set<string> {
  if (!storage) return new Set()
  try {
    return new Set(parseVotedIds(storage.getItem(HELPFUL_VOTES_STORAGE_KEY)))
  } catch {
    return new Set()
  }
}

/** Add one id; the oldest entries drop off past the cap so storage cannot grow without bound. */
export function rememberVotedReview(
  reviewId: string,
  storage: StorageLike | null = defaultStorage()
): void {
  if (!storage || !SAFE_REVIEW_ID.test(reviewId)) return
  try {
    const ids = parseVotedIds(storage.getItem(HELPFUL_VOTES_STORAGE_KEY)).filter((id) => id !== reviewId)
    ids.push(reviewId)
    storage.setItem(HELPFUL_VOTES_STORAGE_KEY, JSON.stringify(ids.slice(-MAX_REMEMBERED)))
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(HELPFUL_VOTES_EVENT))
  } catch {
    // Storage full or blocked: the vote still counted on the server.
  }
}

/**
 * Whether a helpful-vote response means this browser has voted: a new vote, or the server
 * saying a vote from us already exists.
 */
export function responseMeansVoted(ok: boolean, json: unknown): boolean {
  if (!ok || !json || typeof json !== "object") return false
  const body = json as { ok?: unknown; added?: unknown; already_voted?: unknown }
  return body.already_voted === true || body.added === true || body.ok === true
}
