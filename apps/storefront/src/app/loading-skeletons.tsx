import styles from "./loading-skeletons.module.css"

/** One shimmer block; decorative, the wrapper carries the status for screen readers. */
function Bone({ className }: { className: string }) {
  return <span className={`${styles.bone} ${className}`} aria-hidden="true" />
}

function CardBones({ count }: { count: number }) {
  return (
    <div className={styles.grid}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className={styles.card}>
          <Bone className={styles.cardImage} />
          <Bone className={styles.lineWide} />
          <Bone className={styles.lineShort} />
          <Bone className={styles.linePrice} />
        </div>
      ))}
    </div>
  )
}

/** Category and search results: breadcrumb, title, filter bar, then the product grid. */
export function ListingSkeleton({ label }: { label: string }) {
  return (
    <div className={styles.page} role="status" aria-label={label} data-testid="listing-skeleton">
      <Bone className={styles.crumb} />
      <Bone className={styles.title} />
      <Bone className={styles.facts} />
      <div className={styles.filterBar}>
        <Bone className={styles.filterButton} />
        <Bone className={styles.chips} />
        <Bone className={styles.sort} />
      </div>
      <CardBones count={10} />
    </div>
  )
}

/** Product page: gallery beside the buy box on wide screens, stacked on phones. */
export function ProductSkeleton() {
  return (
    <div
      className={styles.page}
      role="status"
      aria-label="Loading product"
      data-testid="product-skeleton"
    >
      <Bone className={styles.crumb} />
      <div className={styles.productLayout}>
        <div className={styles.gallery}>
          <Bone className={styles.galleryMain} />
          <div className={styles.thumbs}>
            {Array.from({ length: 4 }, (_, i) => (
              <Bone key={i} className={styles.thumb} />
            ))}
          </div>
        </div>
        <div className={styles.buyBox}>
          <Bone className={styles.productTitle} />
          <Bone className={styles.lineShort} />
          <Bone className={styles.price} />
          <Bone className={styles.option} />
          <Bone className={styles.option} />
          <Bone className={styles.cta} />
          <Bone className={styles.delivery} />
        </div>
      </div>
    </div>
  )
}
