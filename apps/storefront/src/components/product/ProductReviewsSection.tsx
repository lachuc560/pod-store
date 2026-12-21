"use client"

import { Camera, CheckCircle2, ChevronDown, Search, SlidersHorizontal, ThumbsUp } from "lucide-react"
import Link from "next/link"
import { useEffect, useId, useMemo, useRef, useState, type ComponentType } from "react"
import { rememberVotedReview, responseMeansVoted } from "@/components/reviews/helpful-votes"
import { useVotedReviewIds } from "@/components/reviews/useVotedReviewIds"
import { formatReviewVerificationLabel, productHref } from "@/lib/filters"
import type { ProductReviewsPayload } from "@/lib/product"
import { Button } from "@/ui/Button"
import { Chip } from "@/ui/Chip"
import { Drawer } from "@/ui/Drawer"
import { StoreImage } from "@/ui/StoreImage"
import styles from "./ProductReviewsSection.module.css"
import { ReviewStars } from "./ReviewStars"
import type { WriteReviewDialogProps } from "./WriteReviewDialog"

export interface ShopReviewListItem {
  id: string
  product_id: string
  product_handle: string
  product_title: string
  author_name: string
  rating: number
  title: string
  body: string
  photos: string[]
  verified: boolean
  provenance?: "verified_order" | "imported" | "demo"
  helpful_count: number
  voted_by_me?: boolean
  source?: string | null
  created_at: string
}

export interface ShopReviewsTabPayload {
  summary: {
    average: number | null
    count: number
    breakdown: Record<1 | 2 | 3 | 4 | 5, number>
  }
  reviews: ShopReviewListItem[]
  page: number
  limit: number
  total: number
  total_pages: number
  has_more: boolean
}

export interface ProductReviewsSectionProps {
  productHandle: string
  productTitle: string
  initialData: ProductReviewsPayload
  shopReviewCount: number
  initialIntent?: {
    tab?: "item" | "shop"
    page?: number
    topic?: string | null
    openWrite?: boolean
    openFilter?: boolean
    photosOnly?: boolean
    openSort?: boolean
    helpfulReviewId?: string | null
  } | null
}

const ITEM_SORT_OPTIONS = [
  { value: "newest", label: "Newest first" },
  { value: "highest", label: "Highest rated" },
  { value: "lowest", label: "Lowest rated" },
] as const

export function ProductReviewsSection({
  productHandle,
  productTitle,
  initialData,
  shopReviewCount,
  initialIntent = null,
}: ProductReviewsSectionProps) {
  const [activeTab, setActiveTab] = useState<"item" | "shop">(initialIntent?.tab ?? "item")
  const [data, setData] = useState<ProductReviewsPayload>(initialData)
  const [shopData, setShopData] = useState<ShopReviewsTabPayload | null>(null)
  const [loading, setLoading] = useState(false)
  const [writeOpen, setWriteOpen] = useState(Boolean(initialIntent?.openWrite))
  const [filterOpen, setFilterOpen] = useState(Boolean(initialIntent?.openFilter))
  const [photosOnly, setPhotosOnly] = useState(Boolean(initialIntent?.photosOnly))
  const [sortOrder, setSortOrder] = useState<"newest" | "highest" | "lowest">("newest")
  const [sortMenuOpen, setSortMenuOpen] = useState(Boolean(initialIntent?.openSort))
  const [reviewSearch, setReviewSearch] = useState("")
  const [WriteDialogComp, setWriteDialogComp] =
    useState<ComponentType<WriteReviewDialogProps> | null>(null)
  const [votedIds, setVotedIds] = useState<Record<string, boolean>>({})
  const [helpfulOverrides, setHelpfulOverrides] = useState<Record<string, number>>({})
  const storedVotes = useVotedReviewIds()
  const firstReviewRef = useRef<HTMLElement | null>(null)
  const sortWrapRef = useRef<HTMLDivElement | null>(null)
  const shouldFocusFirstRef = useRef(false)
  const didRunIntentRef = useRef(false)
  const sortListId = useId()

  useEffect(() => {
    if (!sortMenuOpen) return
    function onDocClick(e: MouseEvent) {
      if (sortWrapRef.current && e.target instanceof Node && !sortWrapRef.current.contains(e.target)) {
        setSortMenuOpen(false)
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setSortMenuOpen(false)
    }
    document.addEventListener("mousedown", onDocClick)
    document.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("mousedown", onDocClick)
      document.removeEventListener("keydown", onKeyDown)
    }
  }, [sortMenuOpen])

  const displayedReviews = useMemo(() => {
    const q = reviewSearch.trim().toLowerCase()
    const filtered = data.reviews.filter((r) => {
      if (photosOnly && (!Array.isArray(r.photos) || r.photos.length === 0)) return false
      if (q && !`${r.title} ${r.body} ${r.author_name}`.toLowerCase().includes(q)) return false
      return true
    })
    return [...filtered].sort((a, b) => {
      if (sortOrder === "highest") return b.rating - a.rating
      if (sortOrder === "lowest") return a.rating - b.rating
      return Date.parse(b.created_at) - Date.parse(a.created_at)
    })
  }, [data.reviews, photosOnly, reviewSearch, sortOrder])

  const activeFilterCount = (data.active_topic ? 1 : 0) + (reviewSearch.trim() ? 1 : 0)
  const currentSortLabel =
    ITEM_SORT_OPTIONS.find((opt) => opt.value === sortOrder)?.label ?? "Newest first"

  useEffect(() => {
    if (!writeOpen || WriteDialogComp) return
    let active = true
    void import("./WriteReviewDialog").then((m) => {
      if (active) setWriteDialogComp(() => m.WriteReviewDialog)
    })
    return () => {
      active = false
    }
  }, [writeOpen, WriteDialogComp])

  async function loadItemPage(nextPage: number, nextTopic: string | null, moveFocus = false) {
    setLoading(true)
    shouldFocusFirstRef.current = moveFocus
    try {
      const sp = new URLSearchParams({ page: String(nextPage), limit: String(data.limit || 5) })
      if (nextTopic) sp.set("topic", nextTopic)
      const res = await fetch(
        `/api/products/${encodeURIComponent(productHandle)}/reviews?${sp.toString()}`,
        { cache: "no-store" }
      )
      if (res.ok) {
        const json = (await res.json()) as ProductReviewsPayload
        setData(json)
      }
    } finally {
      setLoading(false)
    }
  }

  async function loadShopPage(nextPage: number, moveFocus = false) {
    setLoading(true)
    shouldFocusFirstRef.current = moveFocus
    try {
      const sp = new URLSearchParams({ page: String(nextPage), limit: "5" })
      const res = await fetch(`/api/reviews?${sp.toString()}`, { cache: "no-store" })
      if (res.ok) {
        const json = (await res.json()) as ShopReviewsTabPayload
        setShopData(json)
      }
    } finally {
      setLoading(false)
    }
  }

  async function handleHelpful(reviewId: string) {
    if (votedIds[reviewId] || storedVotes.has(reviewId)) return
    try {
      const res = await fetch(`/api/reviews/${encodeURIComponent(reviewId)}/helpful`, {
        method: "POST",
      })
      if (res.ok) {
        const json = (await res.json()) as { helpful_count?: number }
        if (responseMeansVoted(res.ok, json)) rememberVotedReview(reviewId)
        setVotedIds((prev) => ({ ...prev, [reviewId]: true }))
        if (typeof json.helpful_count === "number") {
          setHelpfulOverrides((prev) => ({ ...prev, [reviewId]: json.helpful_count! }))
        }
      }
    } catch {
      // Ignore transient network errors
    }
  }

  useEffect(() => {
    if (!shouldFocusFirstRef.current || loading) return
    shouldFocusFirstRef.current = false
    firstReviewRef.current?.focus()
  }, [data, shopData, loading])

  useEffect(() => {
    if (!initialIntent || didRunIntentRef.current) return
    didRunIntentRef.current = true
    if (initialIntent.tab === "shop") {
      void loadShopPage(1, false)
    } else if (initialIntent.page || initialIntent.topic !== undefined) {
      void loadItemPage(
        initialIntent.page ?? 1,
        initialIntent.topic ?? data.active_topic,
        Boolean(initialIntent.page && initialIntent.page !== data.page)
      )
    }
    if (initialIntent.helpfulReviewId) {
      void handleHelpful(initialIntent.helpfulReviewId)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fire once on lazy mount with initial click intent
  }, [])

  const totalCount = data.summary?.count ?? 0
  const totalPages = Math.max(1, Math.ceil(data.total / Math.max(1, data.limit)))
  const effectiveShopCount = shopData?.summary?.count ?? shopReviewCount

  const customerPhotos =
    Array.isArray(data.all_photos) && data.all_photos.length > 0
      ? data.all_photos
      : data.reviews.flatMap((r) =>
          r.photos.map((url) => ({
            url,
            review_id: r.id,
            author_name: r.author_name,
            title: r.title,
          }))
        )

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
            aria-selected={activeTab === "item"}
            className={[styles.tabBtn, activeTab === "item" ? styles.tabBtnActive : ""]
              .filter(Boolean)
              .join(" ")}
            onClick={() => setActiveTab("item")}
            data-testid="reviews-tab-item"
          >
            This item{totalCount > 0 ? ` (${totalCount})` : ""}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "shop"}
            className={[styles.tabBtn, activeTab === "shop" ? styles.tabBtnActive : ""]
              .filter(Boolean)
              .join(" ")}
            onClick={() => {
              setActiveTab("shop")
              if (!shopData) void loadShopPage(1, false)
            }}
            data-testid="reviews-tab-shop"
          >
            Shop reviews{effectiveShopCount > 0 ? ` (${effectiveShopCount})` : ""}
          </button>
        </div>
      </div>

      {activeTab === "item" ? (
        totalCount === 0 ? (
          <div className={styles.emptyInvite} data-testid="reviews-empty-invite">
            <div>
              <p className={styles.emptyHeading}>Bought this item?</p>
              <p className={styles.emptySub}>
                Share how the print quality, material, and personalization turned out once your
                order arrives.
              </p>
            </div>
            <Button
              variant="primary"
              size="md"
              onClick={() => setWriteOpen(true)}
              data-testid="write-review-trigger"
            >
              Write a review
            </Button>
          </div>
        ) : (
          <>
            <div className={styles.header}>
              <div className={styles.summaryCard}>
                <div className={styles.scoreRow}>
                  <span className={styles.scoreValue}>
                    {data.summary.average !== null ? data.summary.average.toFixed(1) : "0.0"}
                  </span>
                  <span className={styles.scoreMeta}>
                    out of 5 ({totalCount} {totalCount === 1 ? "review" : "reviews"})
                  </span>
                </div>

                <div className={styles.breakdown} role="group" aria-label="Rating breakdown">
                  {([5, 4, 3, 2, 1] as const).map((star) => {
                    const count = data.summary.breakdown[star] ?? 0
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

              {data.topics.length > 0 && (
                <div className={styles.topicsBox} data-testid="mentioned-in-reviews">
                  <p className={styles.topicsLabel}>Mentioned in reviews</p>
                  <div className={styles.topicsList}>
                    <Chip
                      selected={!data.active_topic}
                      onClick={() => void loadItemPage(1, null, false)}
                      disabled={loading}
                    >
                      All ({totalCount})
                    </Chip>
                    {data.topics.map((topic) => (
                      <Chip
                        key={topic.slug}
                        selected={data.active_topic === topic.slug}
                        count={topic.count}
                        onClick={() =>
                          void loadItemPage(
                            1,
                            data.active_topic === topic.slug ? null : topic.slug,
                            false
                          )
                        }
                        disabled={loading}
                      >
                        {topic.label}
                      </Chip>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className={styles.controlsRow} data-testid="product-reviews-controls">
              <div className={styles.sortWrap} ref={sortWrapRef}>
                <button
                  type="button"
                  className={styles.controlBtn}
                  aria-haspopup="listbox"
                  aria-expanded={sortMenuOpen}
                  aria-controls={sortListId}
                  onClick={() => setSortMenuOpen((v) => !v)}
                  data-testid="product-reviews-sort"
                >
                  <span>Sort: {currentSortLabel}</span>
                  <ChevronDown size={15} aria-hidden="true" />
                </button>
                {sortMenuOpen && (
                  <ul
                    id={sortListId}
                    role="listbox"
                    aria-label="Sort product reviews"
                    className={styles.sortMenu}
                  >
                    {ITEM_SORT_OPTIONS.map((opt) => (
                      <li key={opt.value} role="option" aria-selected={sortOrder === opt.value}>
                        <button
                          type="button"
                          className={[
                            styles.sortOption,
                            sortOrder === opt.value ? styles.sortOptionActive : "",
                          ]
                            .filter(Boolean)
                            .join(" ")}
                          onClick={() => {
                            setSortOrder(opt.value)
                            setSortMenuOpen(false)
                          }}
                        >
                          {opt.label}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <button
                type="button"
                className={[styles.controlBtn, photosOnly ? styles.controlBtnActive : ""]
                  .filter(Boolean)
                  .join(" ")}
                aria-pressed={photosOnly}
                onClick={() => setPhotosOnly((prev) => !prev)}
                data-testid="product-reviews-photos-only"
              >
                <Camera size={15} aria-hidden="true" />
                <span>Photos only</span>
              </button>

              <button
                type="button"
                className={[
                  styles.mobileFilterBtn,
                  activeFilterCount > 0 ? styles.controlBtnActive : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                onClick={() => setFilterOpen(true)}
                data-testid="product-reviews-filter-open"
              >
                <SlidersHorizontal size={15} aria-hidden="true" />
                <span>Filter</span>
                {activeFilterCount > 0 && (
                  <span className={styles.filterCountBadge} data-testid="product-reviews-filter-count">
                    {activeFilterCount}
                  </span>
                )}
              </button>
            </div>

            <Drawer
              open={filterOpen}
              onClose={() => setFilterOpen(false)}
              side="right"
              title={
                activeFilterCount > 0 ? `Filter reviews (${activeFilterCount})` : "Filter reviews"
              }
              testId="product-reviews-filter-sheet"
              footer={
                <div className={styles.sheetFooter}>
                  <Button
                    variant="secondary"
                    size="md"
                    onClick={() => {
                      setReviewSearch("")
                      if (data.active_topic) void loadItemPage(1, null, false)
                    }}
                  >
                    Clear filters
                  </Button>
                  <Button variant="primary" size="md" onClick={() => setFilterOpen(false)}>
                    Show reviews ({displayedReviews.length})
                  </Button>
                </div>
              }
            >
              <div className={styles.sheetStack}>
                <div className={styles.sheetSection}>
                  <label htmlFor="product-reviews-search" className={styles.topicsLabel}>
                    Search reviews
                  </label>
                  <div className={styles.searchField}>
                    <Search size={15} className={styles.searchIcon} aria-hidden="true" />
                    <input
                      id="product-reviews-search"
                      type="search"
                      value={reviewSearch}
                      onChange={(e) => setReviewSearch(e.target.value)}
                      placeholder="Search by keyword"
                      className={styles.searchInput}
                      data-testid="product-reviews-search-input"
                    />
                  </div>
                </div>

                {data.topics.length > 0 && (
                  <div className={styles.sheetSection}>
                    <p className={styles.topicsLabel}>Mentioned in reviews</p>
                    <div className={styles.topicsList}>
                      <Chip
                        selected={!data.active_topic}
                        onClick={() => void loadItemPage(1, null, false)}
                        disabled={loading}
                      >
                        All ({totalCount})
                      </Chip>
                      {data.topics.map((topic) => (
                        <Chip
                          key={`sheet-${topic.slug}`}
                          selected={data.active_topic === topic.slug}
                          count={topic.count}
                          onClick={() =>
                            void loadItemPage(
                              1,
                              data.active_topic === topic.slug ? null : topic.slug,
                              false
                            )
                          }
                          disabled={loading}
                        >
                          {topic.label}
                        </Chip>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </Drawer>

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
                        src={photo.url}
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
              {displayedReviews.length === 0 ? (
                <div className={styles.emptyInvite}>
                  <p className={styles.emptySub}>No reviews match your current filters.</p>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setPhotosOnly(false)
                      setReviewSearch("")
                      if (data.active_topic) void loadItemPage(1, null, false)
                    }}
                  >
                    Clear filters
                  </Button>
                </div>
              ) : (
                displayedReviews.map((review, index) => {
                const verifiedLabel = formatReviewVerificationLabel(
                  review.verified,
                  review.source,
                  review.provenance
                )
                const helpfulCount = helpfulOverrides[review.id] ?? review.helpful_count ?? 0
                const voted = Boolean(votedIds[review.id]) || storedVotes.has(review.id)
                return (
                  <article
                    key={review.id}
                    ref={index === 0 ? firstReviewRef : undefined}
                    tabIndex={-1}
                    className={styles.reviewCard}
                  >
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
                            src={photo}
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
                      <button
                        type="button"
                        className={[styles.helpfulBtn, voted ? styles.helpfulBtnVoted : ""]
                          .filter(Boolean)
                          .join(" ")}
                        aria-pressed={voted}
                        onClick={() => void handleHelpful(review.id)}
                      >
                        <ThumbsUp size={13} aria-hidden="true" />
                        <span>
                          {voted ? "Marked helpful" : "Helpful"}
                          {helpfulCount > 0 ? ` (${helpfulCount})` : ""}
                        </span>
                      </button>
                    </div>
                  </article>
                )
              })
              )}
            </div>

            <div className={styles.pagerBar}>
              <nav className={styles.pager} aria-label="Review pages">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={loading || data.page <= 1}
                  onClick={() => void loadItemPage(data.page - 1, data.active_topic, true)}
                  data-testid="review-pager-prev"
                >
                  Previous
                </Button>
                <span className={styles.pagerInfo} data-testid="review-pager-counter">
                  {data.page} / {totalPages}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={loading || !data.has_more}
                  onClick={() => void loadItemPage(data.page + 1, data.active_topic, true)}
                  data-testid="review-pager-next"
                >
                  Next
                </Button>
              </nav>

              <Button
                variant="secondary"
                size="sm"
                onClick={() => setWriteOpen(true)}
                data-testid="write-review-trigger"
              >
                Write your review
              </Button>
            </div>
          </>
        )
      ) : (
        <div className={styles.shopTabBody} data-testid="shop-reviews-tab-panel">
          {loading && !shopData ? (
            <p className={styles.emptySub}>Loading shop reviews...</p>
          ) : !shopData || shopData.reviews.length === 0 ? (
            <div className={styles.emptyInvite}>
              <div>
                <p className={styles.emptyHeading}>Verified shop reviews appear after delivery</p>
                <p className={styles.emptySub}>
                  Read how reviews are collected or share feedback on a delivered order.
                </p>
              </div>
              <Link href="/reviews" className={styles.allReviewsLink}>
                Visit reviews page
              </Link>
            </div>
          ) : (
            <>
              <div className={styles.reviewList}>
                {shopData.reviews.map((review, index) => {
                  const verifiedLabel = formatReviewVerificationLabel(
                    review.verified,
                    review.source,
                    review.provenance
                  )
                    return (
                    <article
                      key={review.id}
                      ref={index === 0 ? firstReviewRef : undefined}
                      tabIndex={-1}
                      className={styles.reviewCard}
                    >
                      <div className={styles.reviewTop}>
                        <ReviewStars rating={review.rating} />
                        {verifiedLabel && (
                          <span className={styles.verifiedBadge}>
                            <CheckCircle2 size={14} aria-hidden="true" />
                            <span>{verifiedLabel}</span>
                          </span>
                        )}
                      </div>
                      <h3 className={styles.reviewTitle}>{review.title}</h3>
                      <p className={styles.reviewBody}>{review.body}</p>
                      <div className={styles.reviewFooter}>
                        <p className={styles.reviewMeta}>
                          {review.author_name} on{" "}
                          <Link
                            href={productHref({
                              id: review.product_id,
                              handle: review.product_handle,
                            })}
                            className={styles.productRefLink}
                          >
                            {review.product_title}
                          </Link>
                        </p>
                      </div>
                    </article>
                  )
                })}
              </div>

              <div className={styles.pagerBar}>
                <nav className={styles.pager} aria-label="Shop review pages">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={loading || shopData.page <= 1}
                    onClick={() => void loadShopPage(shopData.page - 1, true)}
                  >
                    Previous
                  </Button>
                  <span className={styles.pagerInfo}>
                    {shopData.page} / {shopData.total_pages}
                  </span>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={loading || !shopData.has_more}
                    onClick={() => void loadShopPage(shopData.page + 1, true)}
                  >
                    Next
                  </Button>
                </nav>

                <Link href="/reviews" className={styles.allReviewsLink}>
                  See all shop reviews
                </Link>
              </div>
            </>
          )}
        </div>
      )}

      {writeOpen && WriteDialogComp && (
        <WriteDialogComp
          open={writeOpen}
          onClose={() => setWriteOpen(false)}
          productHandle={productHandle}
          productTitle={productTitle}
        />
      )}
    </section>
  )
}
