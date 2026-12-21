"use client"

import {
  Camera,
  CheckCircle2,
  ChevronDown,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  ThumbsUp,
} from "lucide-react"
import Link from "next/link"
import { useEffect, useId, useRef, useState, type ComponentType, type FormEvent } from "react"
import type { WriteReviewDialogProps } from "@/components/product/WriteReviewDialog"
import { rememberVotedReview, responseMeansVoted } from "@/components/reviews/helpful-votes"
import { useVotedReviewIds } from "@/components/reviews/useVotedReviewIds"
import { formatReviewVerificationLabel, productHref } from "@/lib/filters"
import { Button } from "@/ui/Button"
import { Chip } from "@/ui/Chip"
import { Drawer } from "@/ui/Drawer"
import { computeStarFillSteps } from "@/ui/Rating"
import { StoreImage } from "@/ui/StoreImage"
import styles from "./page.module.css"

export interface ShopHubReviewItem {
  id: string
  product_id: string
  product_handle: string
  product_title: string
  product_type: string
  product_thumbnail: string | null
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

export interface ShopReviewsHubPayload {
  summary: {
    average: number | null
    count: number
    breakdown: Record<1 | 2 | 3 | 4 | 5, number>
  }
  real_summary: {
    average: number | null
    count: number
    breakdown: Record<1 | 2 | 3 | 4 | 5, number>
  }
  by_product_type: Array<{
    product_type: string
    label: string
    average: number
    count: number
  }>
  topics: Array<{
    slug: string
    label: string
    count: number
  }>
  reviews: ShopHubReviewItem[]
  page: number
  limit: number
  total: number
  total_pages: number
  has_more: boolean
}

const SORT_OPTIONS = [
  { value: "newest", label: "Newest first" },
  { value: "highest", label: "Highest rated" },
  { value: "lowest", label: "Lowest rated" },
] as const

export function ReviewsHubClient({ initialData }: { initialData: ShopReviewsHubPayload }) {
  const [data, setData] = useState<ShopReviewsHubPayload>(initialData)
  const [query, setQuery] = useState("")
  const [sort, setSort] = useState<"newest" | "highest" | "lowest">("newest")
  const [sortOpen, setSortOpen] = useState(false)
  const [ratingFilter, setRatingFilter] = useState<number | null>(null)
  const [productType, setProductType] = useState<string>("")
  const [topic, setTopic] = useState<string>("")
  const [withPhotos, setWithPhotos] = useState(false)
  const [filterSheetOpen, setFilterSheetOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [writeOpen, setWriteOpen] = useState(false)
  const [WriteDialogComp, setWriteDialogComp] =
    useState<ComponentType<WriteReviewDialogProps> | null>(null)
  const [votedIds, setVotedIds] = useState<Record<string, boolean>>(() => {
    const map: Record<string, boolean> = {}
    for (const r of initialData.reviews) {
      if (r.voted_by_me) map[r.id] = true
    }
    return map
  })
  const [helpfulCounts, setHelpfulCounts] = useState<Record<string, number>>({})
  const storedVotes = useVotedReviewIds()

  const sortWrapRef = useRef<HTMLDivElement>(null)
  const firstReviewRef = useRef<HTMLElement | null>(null)
  const shouldFocusFirstRef = useRef(false)
  const sortListId = useId()

  useEffect(() => {
    if (!writeOpen || WriteDialogComp) return
    let active = true
    void import("@/components/product/WriteReviewDialog").then((m) => {
      if (active) setWriteDialogComp(() => m.WriteReviewDialog)
    })
    return () => {
      active = false
    }
  }, [writeOpen, WriteDialogComp])

  useEffect(() => {
    if (!sortOpen) return
    function onDocClick(e: MouseEvent) {
      if (sortWrapRef.current && e.target instanceof Node && !sortWrapRef.current.contains(e.target)) {
        setSortOpen(false)
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setSortOpen(false)
    }
    document.addEventListener("mousedown", onDocClick)
    document.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("mousedown", onDocClick)
      document.removeEventListener("keydown", onKeyDown)
    }
  }, [sortOpen])

  useEffect(() => {
    if (!shouldFocusFirstRef.current || loading) return
    shouldFocusFirstRef.current = false
    firstReviewRef.current?.focus()
  }, [data, loading])

  async function fetchFiltered(opts: {
    q?: string
    sort?: "newest" | "highest" | "lowest"
    rating?: number | null
    productType?: string
    topic?: string
    withPhotos?: boolean
    page?: number
    moveFocus?: boolean
  }) {
    const nextQ = opts.q !== undefined ? opts.q : query
    const nextSort = opts.sort !== undefined ? opts.sort : sort
    const nextRating = opts.rating !== undefined ? opts.rating : ratingFilter
    const nextType = opts.productType !== undefined ? opts.productType : productType
    const nextTopic = opts.topic !== undefined ? opts.topic : topic
    const nextPhotos = opts.withPhotos !== undefined ? opts.withPhotos : withPhotos
    const nextPage = opts.page ?? 1

    setLoading(true)
    setLoadError(null)
    shouldFocusFirstRef.current = Boolean(opts.moveFocus)

    const sp = new URLSearchParams({ page: String(nextPage), limit: "10", sort: nextSort })
    if (nextQ.trim()) sp.set("q", nextQ.trim())
    if (nextRating !== null) sp.set("rating", String(nextRating))
    if (nextType) sp.set("product_type", nextType)
    if (nextTopic) sp.set("topic", nextTopic)
    if (nextPhotos) sp.set("with_photos", "true")

    try {
      const res = await fetch(`/api/reviews?${sp.toString()}`, { cache: "no-store" })
      if (!res.ok) {
        setLoadError("Could not load reviews right now. Please try again.")
        return
      }
      const json = (await res.json()) as ShopReviewsHubPayload
      setData(json)
      setVotedIds((prev) => {
        const next = { ...prev }
        for (const r of json.reviews) {
          if (r.voted_by_me) next[r.id] = true
        }
        return next
      })
    } catch {
      setLoadError("Could not reach the reviews service. Please try again.")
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
          setHelpfulCounts((prev) => ({ ...prev, [reviewId]: json.helpful_count! }))
        }
      }
    } catch {
      // Ignore transient error
    }
  }

  function handleSearchSubmit(e: FormEvent) {
    e.preventDefault()
    void fetchFiltered({ q: query, page: 1 })
  }

  const totalApproved = data.summary.count
  // The summary counts every approved review; real_summary leaves demo reviews out. When the
  // two differ, the numbers include demo data and must not be called "verified".
  const includesDemo = data.summary.count > data.real_summary.count
  const hasEnoughForSummary = totalApproved >= 3
  const currentSortLabel = SORT_OPTIONS.find((o) => o.value === sort)?.label || "Newest first"

  return (
    <div className={styles.page}>
      <header className={styles.heroHeader}>
        <div className={styles.heroCopy}>
          <h1 className={styles.title}>Customer reviews</h1>
          <p className={styles.subtitle}>
            {includesDemo
              ? "Each review shows where it came from. Reviews marked Verified purchase are tied to a delivered order. Some reviews and the totals on this page are demo data until the shop has real buyer reviews."
              : "Each review shows where it came from. Reviews marked Verified purchase are tied to a delivered order, so you can judge print clarity, materials, and personalization accuracy."}
          </p>
        </div>
        <Button
          variant="primary"
          size="md"
          onClick={() => setWriteOpen(true)}
          data-testid="hub-write-review-btn"
        >
          Write a review
        </Button>
      </header>

      {!hasEnoughForSummary ? (
        <section className={styles.earlyEmpty} data-testid="reviews-hub-empty">
          <div className={styles.earlyLead}>
            <ShieldCheck size={28} className={styles.earlyIcon} aria-hidden="true" />
            <div>
              <h2 className={styles.earlyHeading}>Reviews appear after first deliveries</h2>
              <p className={styles.earlyBody}>
                We never invent ratings or publish unverified comments. Once orders are delivered
                and at least 3 verified buyer reviews are approved, ratings and topic summaries
                appear here automatically.
              </p>
            </div>
          </div>

          <ol className={styles.howList}>
            <li className={styles.howCard}>
              <strong className={styles.howStep}>Order delivered</strong>
              <span className={styles.howDesc}>
                After your personalized item arrives, we email a single-use review link tied to that
                order line.
              </span>
            </li>
            <li className={styles.howCard}>
              <strong className={styles.howStep}>Verified buyer check</strong>
              <span className={styles.howDesc}>
                Shoppers can also click Write a review and verify their delivered order number and
                email address.
              </span>
            </li>
            <li className={styles.howCard}>
              <strong className={styles.howStep}>Checked before publishing</strong>
              <span className={styles.howDesc}>
                Reviews go through a quick moderation check for spam and privacy before going live.
              </span>
            </li>
          </ol>
        </section>
      ) : (
        <>
          <section className={styles.summaryGrid} aria-label="Overall rating summary" data-testid="reviews-hub-summary">
            <div className={styles.summaryCard}>
              <div className={styles.scoreLine}>
                <span className={styles.scoreBig}>
                  {data.summary.average !== null ? data.summary.average.toFixed(1) : "0.0"}
                </span>
                <span className={styles.scoreOutOf}>
                  out of 5 ({totalApproved} {totalApproved === 1 ? "review" : "reviews"})
                </span>
                {includesDemo && (
                  <span className={styles.demoNote} data-testid="reviews-hub-demo-note">
                    Demo data
                  </span>
                )}
              </div>

              <div className={styles.breakdown} role="group" aria-label="Filter by star rating">
                {([5, 4, 3, 2, 1] as const).map((star) => {
                  const count = data.summary.breakdown[star] ?? 0
                  const pct = totalApproved > 0 ? Math.round((count / totalApproved) * 100) : 0
                  const selected = ratingFilter === star
                  return (
                    <button
                      key={star}
                      type="button"
                      className={[styles.barRowBtn, selected ? styles.barRowActive : ""]
                        .filter(Boolean)
                        .join(" ")}
                      aria-pressed={selected}
                      onClick={() => {
                        const next = selected ? null : star
                        setRatingFilter(next)
                        void fetchFiltered({ rating: next, page: 1 })
                      }}
                    >
                      <span>{star} star</span>
                      <span className={styles.barTrack} aria-hidden="true">
                        <span className={styles.barFill} style={{ width: `${pct}%` }} />
                      </span>
                      <span className={styles.barCount}>{count}</span>
                    </button>
                  )
                })}
              </div>
            </div>

            <div className={styles.metaStack}>
              {data.by_product_type.length > 0 && (
                <div className={styles.panelBox} data-testid="reviews-by-product-type">
                  <h2 className={styles.panelTitle}>Rating by product type</h2>
                  <div className={styles.typeGrid}>
                    {data.by_product_type.map((pt) => {
                      const active = productType === pt.product_type
                      return (
                        <button
                          key={pt.product_type}
                          type="button"
                          className={[styles.typeCard, active ? styles.typeCardActive : ""]
                            .filter(Boolean)
                            .join(" ")}
                          aria-pressed={active}
                          onClick={() => {
                            const next = active ? "" : pt.product_type
                            setProductType(next)
                            void fetchFiltered({ productType: next, page: 1 })
                          }}
                        >
                          <span className={styles.typeLabel}>{pt.label}</span>
                          <span className={styles.typeScore}>
                            {pt.average.toFixed(1)} / 5 ({pt.count})
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}

              {data.topics.length > 0 && (
                <div className={styles.panelBox} data-testid="reviews-hub-topics">
                  <h2 className={styles.panelTitle}>Mentioned in reviews</h2>
                  <div className={styles.chipRow}>
                    <Chip
                      selected={!topic}
                      onClick={() => {
                        setTopic("")
                        void fetchFiltered({ topic: "", page: 1 })
                      }}
                    >
                      All topics
                    </Chip>
                    {data.topics.map((t) => (
                      <Chip
                        key={t.slug}
                        selected={topic === t.slug}
                        count={t.count}
                        onClick={() => {
                          const next = topic === t.slug ? "" : t.slug
                          setTopic(next)
                          void fetchFiltered({ topic: next, page: 1 })
                        }}
                      >
                        {t.label}
                      </Chip>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </section>

          <section className={styles.controlsBar} aria-label="Search and filter reviews">
            <form
              className={`${styles.searchForm} ${styles.desktopOnlyFlex}`}
              onSubmit={handleSearchSubmit}
              role="search"
            >
              <label htmlFor="reviews-search-input" className={styles.srOnly}>
                Search customer reviews
              </label>
              <div className={styles.searchField}>
                <Search size={16} className={styles.searchIcon} aria-hidden="true" />
                <input
                  id="reviews-search-input"
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search reviews by keyword or product"
                  className={styles.searchInput}
                  data-testid="reviews-search-input"
                />
              </div>
              <Button type="submit" variant="secondary" size="md" disabled={loading}>
                Search
              </Button>
            </form>

            <div className={styles.filterGroup}>
              <div className={styles.sortWrap} ref={sortWrapRef}>
                <button
                  type="button"
                  className={styles.sortTrigger}
                  aria-haspopup="listbox"
                  aria-expanded={sortOpen}
                  aria-controls={sortListId}
                  onClick={() => setSortOpen((v) => !v)}
                  data-testid="reviews-sort-trigger"
                >
                  <span>Sort: {currentSortLabel}</span>
                  <ChevronDown size={15} aria-hidden="true" />
                </button>
                {sortOpen && (
                  <ul
                    id={sortListId}
                    role="listbox"
                    aria-label="Sort reviews"
                    className={styles.sortMenu}
                  >
                    {SORT_OPTIONS.map((opt) => (
                      <li key={opt.value} role="option" aria-selected={sort === opt.value}>
                        <button
                          type="button"
                          className={[
                            styles.sortOption,
                            sort === opt.value ? styles.sortOptionActive : "",
                          ]
                            .filter(Boolean)
                            .join(" ")}
                          onClick={() => {
                            setSort(opt.value)
                            setSortOpen(false)
                            void fetchFiltered({ sort: opt.value, page: 1 })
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
                className={[styles.photoToggle, withPhotos ? styles.photoToggleActive : ""]
                  .filter(Boolean)
                  .join(" ")}
                aria-pressed={withPhotos}
                onClick={() => {
                  const next = !withPhotos
                  setWithPhotos(next)
                  void fetchFiltered({ withPhotos: next, page: 1 })
                }}
                data-testid="reviews-with-photos-toggle"
              >
                <Camera size={15} aria-hidden="true" />
                <span>Photos only</span>
              </button>

              {(() => {
                const activeSheetCount =
                  (productType ? 1 : 0) +
                  (topic ? 1 : 0) +
                  (query.trim() ? 1 : 0) +
                  (ratingFilter !== null ? 1 : 0)
                return (
                  <button
                    type="button"
                    className={[
                      styles.mobileFilterBtn,
                      activeSheetCount > 0 ? styles.photoToggleActive : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    onClick={() => setFilterSheetOpen(true)}
                    data-testid="reviews-filter-open"
                  >
                    <SlidersHorizontal size={15} aria-hidden="true" />
                    <span>Filter</span>
                    {activeSheetCount > 0 && (
                      <span className={styles.filterCountBadge} data-testid="reviews-filter-count">
                        {activeSheetCount}
                      </span>
                    )}
                  </button>
                )
              })()}
            </div>
          </section>

          <Drawer
            open={filterSheetOpen}
            onClose={() => setFilterSheetOpen(false)}
            side="right"
            title={(() => {
              const count =
                (productType ? 1 : 0) +
                (topic ? 1 : 0) +
                (query.trim() ? 1 : 0) +
                (ratingFilter !== null ? 1 : 0)
              return count > 0 ? `Filter reviews (${count})` : "Filter reviews"
            })()}
            testId="reviews-filter-sheet"
            footer={
              <div className={styles.sheetFooter}>
                <Button
                  variant="secondary"
                  size="md"
                  onClick={() => {
                    setQuery("")
                    setRatingFilter(null)
                    setProductType("")
                    setTopic("")
                    void fetchFiltered({ q: "", rating: null, productType: "", topic: "", page: 1 })
                  }}
                >
                  Clear filters
                </Button>
                <Button
                  variant="primary"
                  size="md"
                  onClick={() => {
                    setFilterSheetOpen(false)
                    void fetchFiltered({ q: query, page: 1 })
                  }}
                >
                  Show reviews ({data.total})
                </Button>
              </div>
            }
          >
            <div className={styles.sheetBodyStack}>
              <form
                className={styles.searchForm}
                onSubmit={(e) => {
                  handleSearchSubmit(e)
                  setFilterSheetOpen(false)
                }}
                role="search"
              >
                <label htmlFor="reviews-sheet-search-input" className={styles.srOnly}>
                  Search customer reviews
                </label>
                <div className={styles.searchField}>
                  <Search size={16} className={styles.searchIcon} aria-hidden="true" />
                  <input
                    id="reviews-sheet-search-input"
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search reviews or products"
                    className={styles.searchInput}
                    data-testid="reviews-sheet-search-input"
                  />
                </div>
                <Button type="submit" variant="secondary" size="md" disabled={loading}>
                  Search
                </Button>
              </form>

              {data.by_product_type.length > 0 && (
                <div className={styles.sheetSection}>
                  <h3 className={styles.panelTitle}>Rating by product type</h3>
                  <div className={styles.typeGrid}>
                    {data.by_product_type.map((pt) => {
                      const active = productType === pt.product_type
                      return (
                        <button
                          key={`sheet-pt-${pt.product_type}`}
                          type="button"
                          className={[styles.typeCard, active ? styles.typeCardActive : ""]
                            .filter(Boolean)
                            .join(" ")}
                          aria-pressed={active}
                          onClick={() => {
                            const next = active ? "" : pt.product_type
                            setProductType(next)
                            void fetchFiltered({ productType: next, page: 1 })
                          }}
                        >
                          <span className={styles.typeLabel}>{pt.label}</span>
                          <span className={styles.typeScore}>
                            {pt.average.toFixed(1)} / 5 ({pt.count})
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}

              {data.topics.length > 0 && (
                <div className={styles.sheetSection}>
                  <h3 className={styles.panelTitle}>Mentioned in reviews</h3>
                  <div className={styles.chipRow}>
                    <Chip
                      selected={!topic}
                      onClick={() => {
                        setTopic("")
                        void fetchFiltered({ topic: "", page: 1 })
                      }}
                    >
                      All topics
                    </Chip>
                    {data.topics.map((t) => (
                      <Chip
                        key={`sheet-topic-${t.slug}`}
                        selected={topic === t.slug}
                        count={t.count}
                        onClick={() => {
                          const next = topic === t.slug ? "" : t.slug
                          setTopic(next)
                          void fetchFiltered({ topic: next, page: 1 })
                        }}
                      >
                        {t.label}
                      </Chip>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </Drawer>

          {loadError && (
            <p className={styles.errorBox} role="alert">
              {loadError}
            </p>
          )}

          {data.reviews.length === 0 ? (
            <div className={styles.emptyFilter} data-testid="reviews-filter-empty">
              <p className={styles.emptyFilterTitle}>No reviews match those filters</p>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setQuery("")
                  setRatingFilter(null)
                  setProductType("")
                  setTopic("")
                  setWithPhotos(false)
                  setSort("newest")
                  void fetchFiltered({
                    q: "",
                    rating: null,
                    productType: "",
                    topic: "",
                    withPhotos: false,
                    sort: "newest",
                    page: 1,
                  })
                }}
              >
                Clear filters
              </Button>
            </div>
          ) : (
            <div className={styles.reviewList} data-testid="reviews-hub-list">
              {data.reviews.map((review, index) => {
                const verifiedLabel = formatReviewVerificationLabel(
                  review.verified,
                  review.source,
                  review.provenance
                )
                const starSteps = computeStarFillSteps(review.rating)
                const helpful = helpfulCounts[review.id] ?? review.helpful_count
                const voted = Boolean(votedIds[review.id]) || storedVotes.has(review.id)
                return (
                  <article
                    key={review.id}
                    ref={index === 0 ? firstReviewRef : undefined}
                    tabIndex={-1}
                    className={styles.reviewCard}
                  >
                    <div className={styles.reviewTop}>
                      <span
                        className={styles.stars}
                        role="img"
                        aria-label={`Rated ${review.rating} out of 5 stars`}
                      >
                        <span className={styles.starsSvgRow} aria-hidden="true">
                          {starSteps.map((kind, idx) => (
                            <svg
                              key={idx}
                              width={14}
                              height={14}
                              viewBox="0 0 24 24"
                              className={kind === "empty" ? styles.starEmpty : styles.starFilled}
                              aria-hidden="true"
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
                        <span>{review.rating} / 5</span>
                      </span>
                      {verifiedLabel && (
                        <span className={styles.verifiedBadge}>
                          <CheckCircle2 size={14} aria-hidden="true" />
                          <span>{verifiedLabel}</span>
                        </span>
                      )}
                    </div>

                    <h3 className={styles.reviewTitle}>{review.title}</h3>
                    <p className={styles.reviewBody}>{review.body}</p>

                    {review.photos.length > 0 && (
                      <div className={styles.reviewPhotos}>
                        {review.photos.map((url, idx) => (
                          <StoreImage
                            key={`${review.id}-p-${idx}`}
                            src={url}
                            alt={`Customer photo ${idx + 1} for ${review.title}`}
                            width={96}
                            height={96}
                            className={styles.reviewPhoto}
                          />
                        ))}
                      </div>
                    )}

                    <div className={styles.reviewBottom}>
                      <div className={styles.reviewAuthorMeta}>
                        <span>
                          {review.author_name} on{" "}
                          {new Date(review.created_at).toLocaleDateString("en-US", {
                            year: "numeric",
                            month: "short",
                            day: "numeric",
                          })}
                        </span>
                        <Link
                          href={productHref({
                            id: review.product_id,
                            handle: review.product_handle,
                          })}
                          className={styles.productLink}
                        >
                          {review.product_title}
                        </Link>
                      </div>

                      <button
                        type="button"
                        className={[styles.helpfulBtn, voted ? styles.helpfulBtnVoted : ""]
                          .filter(Boolean)
                          .join(" ")}
                        aria-pressed={voted}
                        onClick={() => void handleHelpful(review.id)}
                        data-testid={`helpful-btn-${review.id}`}
                      >
                        <ThumbsUp size={13} aria-hidden="true" />
                        <span>
                          {voted ? "Marked helpful" : "Helpful"}
                          {helpful > 0 ? ` (${helpful})` : ""}
                        </span>
                      </button>
                    </div>
                  </article>
                )
              })}
            </div>
          )}

          {data.total_pages > 1 && (
            <nav className={styles.pager} aria-label="Reviews pagination">
              <Button
                variant="secondary"
                size="sm"
                disabled={loading || data.page <= 1}
                onClick={() => void fetchFiltered({ page: data.page - 1, moveFocus: true })}
              >
                Previous
              </Button>
              <span className={styles.pagerInfo}>
                {data.page} / {data.total_pages}
              </span>
              <Button
                variant="secondary"
                size="sm"
                disabled={loading || !data.has_more}
                onClick={() => void fetchFiltered({ page: data.page + 1, moveFocus: true })}
              >
                Next
              </Button>
            </nav>
          )}
        </>
      )}

      {writeOpen && WriteDialogComp && (
        <WriteDialogComp open={writeOpen} onClose={() => setWriteOpen(false)} />
      )}
    </div>
  )
}
