import styles from "./Rating.module.css"

export interface RatingProps {
  rating?: number | null
  count?: number | null
  className?: string
  showScore?: boolean
}

const STAR_POLY = "12,2 15,8 22,9 17,14 18,21 12,17 6,21 7,14 2,9 9,8"
const STAR_HALF_POLY = "12,2 9,8 2,9 7,14 6,21 12,17"

export function computeStarFillSteps(rating: number): Array<"full" | "half" | "empty"> {
  const clamped = Math.max(0, Math.min(5, rating))
  const roundedHalf = Math.round(clamped * 2) / 2
  const steps: Array<"full" | "half" | "empty"> = []
  for (let i = 1; i <= 5; i += 1) {
    if (roundedHalf >= i) {
      steps.push("full")
    } else if (roundedHalf >= i - 0.5) {
      steps.push("half")
    } else {
      steps.push("empty")
    }
  }
  return steps
}

export function Rating({ rating, count, className, showScore = false }: RatingProps) {
  if (
    typeof rating !== "number" ||
    !Number.isFinite(rating) ||
    rating <= 0 ||
    typeof count !== "number" ||
    !Number.isFinite(count) ||
    count <= 0
  ) {
    return null
  }

  const clamped = Math.max(0.5, Math.min(5, rating))
  const formatted = clamped.toFixed(1)
  const stars = computeStarFillSteps(clamped)
  const reviewWord = count === 1 ? "review" : "reviews"

  return (
    <span
      className={[styles.rating, className || ""].filter(Boolean).join(" ")}
      aria-label={`${formatted} out of 5 from ${count} ${reviewWord}`}
      data-testid="product-rating"
    >
      <svg
        width={69}
        height={13}
        viewBox="0 0 128 24"
        className={styles.stars}
        aria-hidden="true"
      >
        {stars.map((kind, idx) => (
          <g
            key={idx}
            transform={`translate(${idx * 26}, 0)`}
            className={kind === "empty" ? styles.starEmpty : styles.starFilled}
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
      {showScore && <span className={styles.score}>{formatted}</span>}
      <span className={styles.count}>({count})</span>
    </span>
  )
}
