import { computeStarFillSteps } from "@/ui/Rating"
import ratingStyles from "@/ui/Rating.module.css"

const STAR_POLY = "12,2 15,8 22,9 17,14 18,21 12,17 6,21 7,14 2,9 9,8"
const STAR_HALF_POLY = "12,2 9,8 2,9 7,14 6,21 12,17"

/**
 * One review's score drawn with the same five-star glyphs the product cards use (ui/Rating).
 * The stars are decorative; the numeric score is real text for screen readers.
 */
export function ReviewStars({ rating, className }: { rating: number; className?: string }) {
  if (typeof rating !== "number" || !Number.isFinite(rating)) return null
  const clamped = Math.max(0, Math.min(5, rating))
  const steps = computeStarFillSteps(clamped)
  const label = Number.isInteger(clamped) ? String(clamped) : clamped.toFixed(1)

  return (
    <span
      className={[ratingStyles.rating, className || ""].filter(Boolean).join(" ")}
      data-testid="review-stars"
    >
      <svg
        width={69}
        height={13}
        viewBox="0 0 128 24"
        className={ratingStyles.stars}
        aria-hidden="true"
        focusable="false"
      >
        {steps.map((kind, idx) => (
          <g
            key={idx}
            transform={`translate(${idx * 26}, 0)`}
            className={kind === "empty" ? ratingStyles.starEmpty : ratingStyles.starFilled}
            data-star={kind}
          >
            {kind === "full" && (
              <polygon points={STAR_POLY} fill="currentColor" stroke="currentColor" strokeWidth={1.5} />
            )}
            {kind === "half" && (
              <>
                <polygon points={STAR_POLY} fill="none" stroke="currentColor" strokeWidth={1.5} />
                <polygon points={STAR_HALF_POLY} fill="currentColor" />
              </>
            )}
            {kind === "empty" && (
              <polygon points={STAR_POLY} fill="none" stroke="currentColor" strokeWidth={1.5} />
            )}
          </g>
        ))}
      </svg>
      <span className="sr-only">Rated {label} out of 5 stars</span>
    </span>
  )
}
