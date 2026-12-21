import { Camera, CheckCircle2, ChevronDown, SlidersHorizontal } from "lucide-react"
import { HelpfulVoteButton } from "@/components/reviews/HelpfulVoteButton"
import { formatReviewVerificationLabel } from "@/lib/filters"
import type { ProductReviewsPayload } from "@/lib/product"
import btnStyles from "@/ui/Button.module.css"
import chipStyles from "@/ui/Chip.module.css"
import { StoreImage } from "@/ui/StoreImage"
import styles from "./ProductReviewsSection.module.css"
import { ReviewStars } from "./ReviewStars"

/**
 * Pure Server Component rendering the initial product reviews section with
 * two tabs ("This item" and "Shop reviews"), pagination + "Write a review",
 * and zero initial client JS. Interactive actions activate lazily via
 * `ProductReviewsLoader`.
 */
export function ProductReviewsStatic({
  initialData,
  shopReviewCount = 0,
}: {
  initialData: ProductReviewsPayload
  shopReviewCount?: number
}) {
  const totalCount = initialData.summary?.count ?? 0
  const totalPages = Math.max(1, Math.ceil(initialData.total / initialData.limit))
  const customerPhotos = (
    Array.isArray(initialData.all_photos) && initialData.all_photos.length > 0
      ? initialData.all_photos
      : initialData.reviews.flatMap((r) =>
          r.photos.map((url) => ({
            url,
            review_id: r.id,
            author_name: r.author_name,
            title: r.title,
          }))
        )
  ).slice(0, 8)

  return (
    <section
      className={styles.section}
      aria-labelledby="product-reviews-heading"
      data-testid="product-reviews"
    >
      <div className={styles.topRow}>
        <h2 id="product-reviews-heading" className={styles.heading}>
          Customer reviews
        </h2>

        <div className={styles.tabList} role="tablist" aria-label="Review scope">
          <button
            type="button"
            role="tab"
            aria-selected="true"
            className={`${styles.tabBtn} ${styles.tabBtnActive}`}
            data-review-tab="item"
            data-testid="reviews-tab-item"
          >
            This item{totalCount > 0 ? ` (${totalCount})` : ""}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected="false"
            className={styles.tabBtn}
            data-review-tab="shop"
            data-testid="reviews-tab-shop"
          >
            Shop reviews{shopReviewCount > 0 ? ` (${shopReviewCount})` : ""}
          </button>
        </div>
      </div>

      {totalCount === 0 ? (
        <div className={styles.emptyInvite} data-testid="reviews-empty-invite">
          <div>
            <p className={styles.emptyHeading}>Bought this item?</p>
            <p className={styles.emptySub}>
              Share how the print quality, material, and personalization turned out once your order
              arrives.
            </p>
          </div>
          <button
            type="button"
            className={`${btnStyles.button} ${btnStyles.primary} ${btnStyles.md}`}
            data-review-write="true"
            data-testid="write-review-trigger"
          >
            Write a review
          </button>
        </div>
      ) : (
        <>
          <div className={styles.header}>
            <div className={styles.summaryCard}>
              <div className={styles.scoreRow}>
                <span className={styles.scoreValue}>
                  {initialData.summary.average !== null
                    ? initialData.summary.average.toFixed(1)
                    : "0.0"}
                </span>
                <span className={styles.scoreMeta}>
                  out of 5 ({totalCount} {totalCount === 1 ? "review" : "reviews"})
                </span>
              </div>

              <div className={styles.breakdown} role="group" aria-label="Rating breakdown">
                {([5, 4, 3, 2, 1] as const).map((star) => {
                  const count = initialData.summary.breakdown[star] ?? 0
                  const pct = totalCount > 0 ? Math.round((count / totalCount) * 100) : 0
                  return (
                    <div key={star} className={styles.breakdownRow}>
                      <span>{star} star</span>
                      <div className={styles.barTrack} aria-hidden="true">
                        <div className={styles.barFill} style={{ width: `${pct}%` }} />
                      </div>
                      <span>{count}</span>
                    </div>
                  )
                })}
              </div>
            </div>

            {initialData.topics.length > 0 && (
              <div className={styles.topicsBox} data-testid="mentioned-in-reviews">
                <p className={styles.topicsLabel}>Mentioned in reviews</p>
                <div className={styles.topicsList}>
                  <button
                    type="button"
                    className={`${chipStyles.chip} ${chipStyles.selected}`}
                    aria-pressed="true"
                    data-review-topic=""
                  >
                    <span>All ({totalCount})</span>
                  </button>
                  {initialData.topics.map((topic) => (
                    <button
                      key={topic.slug}
                      type="button"
                      className={chipStyles.chip}
                      aria-pressed="false"
                      data-review-topic={topic.slug}
                    >
                      <span>{topic.label}</span>
                      <span className={chipStyles.count}>{topic.count}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className={styles.controlsRow} data-testid="product-reviews-controls">
            <button
              type="button"
              className={styles.controlBtn}
              data-review-sort="true"
              data-testid="product-reviews-sort"
            >
              <span>Sort: Newest first</span>
              <ChevronDown size={15} aria-hidden="true" />
            </button>

            <button
              type="button"
              className={styles.controlBtn}
              aria-pressed="false"
              data-review-photos="true"
              data-testid="product-reviews-photos-only"
            >
              <Camera size={15} aria-hidden="true" />
              <span>Photos only</span>
            </button>

            <button
              type="button"
              className={styles.mobileFilterBtn}
              data-review-filter="true"
              data-testid="product-reviews-filter-open"
            >
              <SlidersHorizontal size={15} aria-hidden="true" />
              <span>Filter</span>
            </button>
          </div>

          {customerPhotos.length > 0 && (
            <div className={styles.customerPhotosBox} data-testid="customer-photos-row">
              <p className={styles.topicsLabel}>Customer photos ({customerPhotos.length})</p>
              <div
                className={styles.customerPhotosScroll}
                tabIndex={0}
                role="region"
                aria-label="Customer photos"
              >
                {customerPhotos.map((photo, idx) => (
                  <div key={`${photo.review_id}-${idx}`} className={styles.customerPhotoItem}>
                    <StoreImage
                      src={
                        /^\/img\/.+\.(?:jpe?g|png|webp)$/i.test(photo.url) &&
                        !photo.url.includes("?")
                          ? `${photo.url}?w=160`
                          : photo.url
                      }
                      alt={`Customer photo by ${photo.author_name}: ${photo.title}`}
                      width={96}
                      height={96}
                      className={styles.reviewPhoto}
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className={styles.reviewList}>
            {initialData.reviews.map((review) => {
              const verifiedLabel = formatReviewVerificationLabel(
                review.verified,
                review.source,
                review.provenance
              )
              return (
                <article key={review.id} className={styles.reviewCard} tabIndex={-1}>
                  <div className={styles.reviewTop}>
                    <ReviewStars rating={review.rating} />
                    {verifiedLabel && (
                      <span className={styles.verifiedBadge} data-testid="review-verified-label">
                        <CheckCircle2 size={14} aria-hidden="true" />
                        <span>{verifiedLabel}</span>
                      </span>
                    )}
                  </div>
                  <h3 className={styles.reviewTitle}>{review.title}</h3>
                  <p className={styles.reviewBody}>{review.body}</p>
                  {review.photos.length > 0 && (
                    <div className={styles.reviewPhotos}>
                      {review.photos.map((photo, idx) => (
                        <StoreImage
                          key={`${review.id}-photo-${idx}`}
                          src={
                            /^\/img\/.+\.(?:jpe?g|png|webp)$/i.test(photo) && !photo.includes("?")
                              ? `${photo}?w=160`
                              : photo
                          }
                          alt={`Customer photo ${idx + 1} for ${review.title}`}
                          width={96}
                          height={96}
                          className={styles.reviewPhoto}
                        />
                      ))}
                    </div>
                  )}
                  <div className={styles.reviewFooter}>
                    <p className={styles.reviewMeta}>
                      {review.author_name} on{" "}
                      {new Date(review.created_at).toLocaleDateString("en-US", {
                        year: "numeric",
                        month: "short",
                        day: "numeric",
                      })}
                    </p>
                    <HelpfulVoteButton
                      reviewId={review.id}
                      helpfulCount={review.helpful_count ?? 0}
                      className={styles.helpfulBtn}
                      votedClassName={styles.helpfulBtnVoted}
                    />
                  </div>
                </article>
              )
            })}
          </div>

          <div className={styles.pagerBar}>
            <nav className={styles.pager} aria-label="Review pages">
              <button
                type="button"
                className={`${btnStyles.button} ${btnStyles.secondary} ${btnStyles.sm}`}
                disabled={initialData.page <= 1}
                data-review-page={Math.max(1, initialData.page - 1)}
              >
                Previous
              </button>
              <span className={styles.pagerInfo} data-testid="review-pager-counter">
                {initialData.page} / {totalPages}
              </span>
              <button
                type="button"
                className={`${btnStyles.button} ${btnStyles.secondary} ${btnStyles.sm}`}
                disabled={!initialData.has_more}
                data-review-page={initialData.page + 1}
              >
                Next
              </button>
            </nav>

            <button
              type="button"
              className={`${btnStyles.button} ${btnStyles.secondary} ${btnStyles.sm}`}
              data-review-write="true"
              data-testid="write-review-trigger"
            >
              Write your review
            </button>
          </div>
        </>
      )}
    </section>
  )
}
