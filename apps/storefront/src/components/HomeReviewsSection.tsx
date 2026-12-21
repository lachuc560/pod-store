import {
  formatReviewerShortName,
  formatReviewVerificationLabel,
  productHref,
} from "@/lib/filters"
import type { RecentHomeReview } from "@/lib/search"
import { StoreImage } from "@/ui/StoreImage"
import { computeStarFillSteps } from "@/ui/Rating"
import styles from "./HomeReviewsSection.module.css"

export function HomeReviewsSection({ reviews }: { reviews: RecentHomeReview[] }) {
  return (
    <section
      className={styles.reviewsBand}
      aria-labelledby="home-reviews-heading"
      data-testid="home-customer-reviews"
    >
      <div className={styles.section}>
        <div className={styles.sectionHeader}>
          <h2 id="home-reviews-heading" className={styles.sectionTitle}>
            What customers say
          </h2>
          <p className={styles.sectionSub}>
            Verified notes from shoppers who personalized gifts and home pieces.
          </p>
        </div>

        <div className={styles.reviewsGrid}>
          {reviews.slice(0, 3).map((review) => {
            const steps = computeStarFillSteps(review.rating)
            const verifiedLabel = formatReviewVerificationLabel(
              review.verified,
              review.source,
              review.provenance
            )
            const formattedDate = new Date(review.created_at).toLocaleDateString("en-US", {
              year: "numeric",
              month: "short",
              day: "numeric",
            })
            const prodUrl = productHref({
              id: review.product_id,
              handle: review.product_handle,
            })
            return (
              <article key={review.id} className={styles.reviewCard}>
                <div className={styles.reviewHeader}>
                  <span
                    className={styles.reviewStars}
                    role="img"
                    aria-label={`Rated ${review.rating.toFixed(1)} out of 5`}
                  >
                    {steps.map((kind, idx) => (
                      <svg
                        key={idx}
                        width={14}
                        height={14}
                        viewBox="0 0 24 24"
                        aria-hidden="true"
                        className={kind === "empty" ? styles.starEmpty : styles.starFilled}
                      >
                        <path
                          d="M12 2.4l2.92 5.92 6.53.95-4.72 4.6 1.11 6.51L12 17.3l-5.84 3.08 1.11-6.51-4.72-4.6 6.53-.95L12 2.4z"
                          fill={kind === "empty" ? "none" : "currentColor"}
                          stroke="currentColor"
                          strokeWidth={1.5}
                          strokeLinejoin="round"
                        />
                      </svg>
                    ))}
                  </span>
                  <span className={styles.reviewDate}>{formattedDate}</span>
                </div>

                <h3 className={styles.reviewTitle}>{review.title}</h3>
                <p className={styles.reviewBody}>{review.body}</p>

                {review.photos[0] && (
                  <div className={styles.reviewPhotoRow}>
                    <StoreImage
                      src={review.photos[0]}
                      alt={`Customer photo for ${review.product_title}`}
                      width={72}
                      height={72}
                      className={styles.reviewPhoto}
                    />
                  </div>
                )}

                <div className={styles.reviewFooter}>
                  <div className={styles.reviewAuthorRow}>
                    <span className={styles.reviewAuthor}>
                      {formatReviewerShortName(review.author_name)}
                    </span>
                    {verifiedLabel && (
                      <span className={styles.reviewVerified}>{verifiedLabel}</span>
                    )}
                  </div>
                  <a href={prodUrl} className={styles.reviewProductLink}>
                    {review.product_thumbnail && (
                      <StoreImage
                        src={review.product_thumbnail}
                        alt={review.product_title}
                        width={40}
                        height={40}
                        className={styles.reviewProductThumb}
                      />
                    )}
                    <span className={styles.reviewProductTitle}>{review.product_title}</span>
                  </a>
                </div>
              </article>
            )
          })}
        </div>
      </div>
    </section>
  )
}
