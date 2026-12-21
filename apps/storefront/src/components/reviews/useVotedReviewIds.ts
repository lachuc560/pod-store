"use client"

import { useEffect, useState } from "react"
import { HELPFUL_VOTES_EVENT, HELPFUL_VOTES_STORAGE_KEY, readVotedReviewIds } from "./helpful-votes"

/**
 * Review ids this browser has voted helpful, read after hydration (the server render and the
 * first client render both start empty, so there is no hydration mismatch) and kept in sync
 * across tabs and components.
 */
export function useVotedReviewIds(): Set<string> {
  const [ids, setIds] = useState<Set<string>>(() => new Set())
  useEffect(() => {
    const sync = () => setIds(readVotedReviewIds())
    sync()
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === HELPFUL_VOTES_STORAGE_KEY) sync()
    }
    window.addEventListener(HELPFUL_VOTES_EVENT, sync)
    window.addEventListener("storage", onStorage)
    return () => {
      window.removeEventListener(HELPFUL_VOTES_EVENT, sync)
      window.removeEventListener("storage", onStorage)
    }
  }, [])
  return ids
}
