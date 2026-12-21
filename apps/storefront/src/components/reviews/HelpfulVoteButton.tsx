"use client"

import { ThumbsUp } from "lucide-react"
import { useVotedReviewIds } from "./useVotedReviewIds"

/**
 * The helpful button in the server-rendered review list. Clicks are still handled by
 * ProductReviewsLoader (via data-review-helpful); this island only shows the pressed state for
 * reviews this browser already voted on, read from localStorage after hydration.
 * The server list passes its two class names in, so the reviews CSS-module class map stays out
 * of the product page's startup JavaScript.
 */
export function HelpfulVoteButton({
  reviewId,
  helpfulCount,
  className,
  votedClassName,
}: {
  reviewId: string
  helpfulCount: number
  className: string
  votedClassName: string
}) {
  const voted = useVotedReviewIds().has(reviewId)
  return (
    <button
      type="button"
      className={[className, voted ? votedClassName : ""].filter(Boolean).join(" ")}
      aria-pressed={voted}
      data-review-helpful={voted ? undefined : reviewId}
    >
      <ThumbsUp size={13} aria-hidden="true" />
      <span>
        {voted ? "Marked helpful" : "Helpful"}
        {helpfulCount > 0 ? ` (${helpfulCount})` : ""}
      </span>
    </button>
  )
}
