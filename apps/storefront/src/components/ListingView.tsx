"use client"

import { SlidersHorizontal } from "lucide-react"
import dynamic from "next/dynamic"
import { useRouter } from "next/navigation"
import { useEffect, useRef, useState, type ReactNode } from "react"
import {
  buildFilterUrl,
  clearAllFilters,
  countActiveFilters,
  formatFacetGroupName,
  formatFacetLabel,
  type ListingFilterState,
  type ListingLimit,
  MULTI_FILTER_KEYS,
  type MultiFilterKey,
  getAvailableSortOptions,
  type SortValue,
  toggleMultiFilter,
} from "@/lib/filters"
import { isQueryTruncated, truncateQueryForDisplay } from "@/lib/query-display"
import type { SearchProductHit, SearchResult } from "@/lib/search"
import { Breadcrumbs, type BreadcrumbItem } from "@/ui/Breadcrumbs"
import { Button } from "@/ui/Button"
import { Chip } from "@/ui/Chip"
import { Listbox } from "@/ui/Listbox"
import { Pagination } from "@/ui/Pagination"
import { StoreImage } from "@/ui/StoreImage"
import { FilterPanel } from "./FilterPanel"
import {
  buildListingFacts,
  buildQuickFilterChips,
  isZeroResults,
  popularRowHeading,
  resolveListingHeading,
} from "./listing-state"
import { PromoBanner } from "./PromoBanner"
import styles from "./ListingView.module.css"

const Drawer = dynamic(() => import("@/ui/Drawer").then((m) => m.Drawer), { ssr: false })
const EmptyState = dynamic(() => import("@/ui/EmptyState").then((m) => m.EmptyState))
const ErrorState = dynamic(() => import("@/ui/ErrorState").then((m) => m.ErrorState))

export interface SubTypeChip {
  label: string
  href: string
  count?: number
  selected?: boolean
  image?: string | null
}

export interface ListingPromoBanner {
  code: string
  text: string
}

export interface ListingLeadImage {
  src: string
  alt: string
}

export interface ListingRelatedLink {
  label: string
  href: string
}

export interface ListingViewProps {
  basePath: string
  title: string
  intro: string
  breadcrumbs: BreadcrumbItem[]
  subTypeChips: SubTypeChip[]
  filters: ListingFilterState
  lockedFacetKeys?: MultiFilterKey[]
  searchResult: SearchResult
  personalisedTypes: Record<string, boolean>
  trendingTerms: string[]
  popularProducts?: SearchProductHit[]
  freeShippingThreshold?: number | null
  occasionThumbnails?: Record<string, string>
  activePromo?: ListingPromoBanner | null
  productGridSlot?: ReactNode
  popularGridSlot?: ReactNode
  /** Theme pages: a picture taken from the top product, shown beside the heading. */
  leadImage?: ListingLeadImage | null
  /** Theme pages: links to related recipient and occasion themes. */
  relatedLinks?: ListingRelatedLink[]
}

/** Intros shorter than this fit on one line at 390px, so they get no toggle on first paint. */
const INTRO_TOGGLE_MIN_CHARS = 40

function withListingWidth(src: string): string {
  return /^\/img\/.+\.(?:jpe?g|png|webp)$/i.test(src) && !src.includes("?") ? `${src}?w=320` : src
}

export function ListingView({
  basePath,
  title,
  intro,
  breadcrumbs,
  subTypeChips,
  filters,
  lockedFacetKeys = [],
  searchResult,
  personalisedTypes,
  trendingTerms,
  popularProducts = [],
  occasionThumbnails = {},
  activePromo = null,
  productGridSlot = null,
  popularGridSlot = null,
  leadImage = null,
  relatedLinks = [],
}: ListingViewProps) {
  const router = useRouter()
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [introExpanded, setIntroExpanded] = useState(false)
  const [introOverflows, setIntroOverflows] = useState(
    intro.trim().length > INTRO_TOGGLE_MIN_CHARS
  )
  const introRef = useRef<HTMLParagraphElement>(null)

  // The intro is clamped to one line. The server guesses from its length whether it overflows;
  // the browser then measures and drops the toggle when the whole text already fits.
  useEffect(() => {
    const el = introRef.current
    if (!el || introExpanded || typeof ResizeObserver === "undefined") return
    const measure = () => setIntroOverflows(el.scrollHeight > el.clientHeight + 1)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [intro, introExpanded])

  const activeCount = countActiveFilters(filters)
  const availableSortOptions = getAvailableSortOptions(
    searchResult.ok ? searchResult.data.available_sorts : null
  )
  const currentSortValue = availableSortOptions.some((o) => o.value === filters.sort)
    ? filters.sort
    : "featured"

  function navigateWithPatch(patch: Partial<ListingFilterState>) {
    const nextUrl = buildFilterUrl(basePath, filters, patch)
    router.push(nextUrl, { scroll: false })
  }

  function handleToggleMulti(key: MultiFilterKey, value: string) {
    navigateWithPatch(toggleMultiFilter(filters, key, value))
  }

  function handleSelectPrice(price: string) {
    navigateWithPatch({ price, page: 1 })
  }

  function handleClearAll() {
    const cleared = clearAllFilters(filters)
    router.push(buildFilterUrl(basePath, cleared), { scroll: false })
  }

  function handleSortChange(nextSort: string) {
    navigateWithPatch({ sort: nextSort as SortValue, page: 1 })
  }

  function handlePageChange(nextPage: number) {
    router.push(buildFilterUrl(basePath, filters, { page: nextPage }))
  }

  function handleLimitChange(nextLimit: ListingLimit) {
    navigateWithPatch({ limit: nextLimit, page: 1 })
  }

  const activeChips: Array<{ id: string; label: string; onRemove: () => void }> = []
  for (const key of MULTI_FILTER_KEYS) {
    if (lockedFacetKeys.includes(key)) continue
    for (const val of filters[key]) {
      activeChips.push({
        id: `${key}-${val}`,
        label: `${formatFacetGroupName(key)}: ${formatFacetLabel(val)}`,
        onRemove: () => handleToggleMulti(key, val),
      })
    }
  }
  if (filters.price) {
    activeChips.push({
      id: `price-${filters.price}`,
      label: `Price: ${formatFacetLabel(filters.price)}`,
      onRemove: () => handleSelectPrice(""),
    })
  }

  const facets = searchResult.ok ? searchResult.data.facets : {}
  const hits = searchResult.ok ? searchResult.data.hits : []
  const total = searchResult.ok ? searchResult.data.total : 0
  const hasMore = searchResult.ok ? searchResult.data.has_more : false
  const totalIsExact = searchResult.ok ? searchResult.data.total_is_exact : true
  const totalLabel = totalIsExact ? String(total) : `${total.toLocaleString()}+`
  const zeroResults = isZeroResults(searchResult)
  const zeroForQuery = zeroResults && filters.q.trim().length > 0
  const heading = resolveListingHeading(title, truncateQueryForDisplay(filters.q), zeroResults)
  const headingFullQuery = isQueryTruncated(filters.q) ? filters.q.trim() : undefined

  const startIdx = total === 0 ? 0 : (filters.page - 1) * filters.limit + 1
  const endIdx = Math.min(total, filters.page * filters.limit)
  const countSummary =
    total <= filters.limit && filters.page === 1 && totalIsExact
      ? `${total} ${total === 1 ? "result" : "results"}`
      : `Showing ${startIdx} to ${endIdx} of ${totalLabel} results`

  const listingFacts = searchResult.ok ? buildListingFacts(hits, personalisedTypes) : []
  const quickChips = buildQuickFilterChips(facets, filters, lockedFacetKeys)

  const occasionQuickChips = !lockedFacetKeys.includes("occasion")
    ? Object.entries(facets.occasion || {})
        .filter(([, count]) => count > 0)
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 6)
        .map(([slug, count]) => {
          const matchingHit = hits.find(
            (h) => Array.isArray(h.occasion) && h.occasion.includes(slug) && h.thumbnail
          )
          const thumb = matchingHit?.thumbnail || occasionThumbnails[slug] || null
          return {
            slug,
            label: formatFacetLabel(slug),
            count,
            thumb,
            selected: filters.occasion.includes(slug),
          }
        })
    : []

  // Zero results hide everything that only makes sense with products on screen: refine text,
  // "See more", type chips, Filters, result count and Sort. Active filter chips stay so the
  // shopper can undo what emptied the page.
  const showControls = searchResult.ok && !zeroResults
  const showIntro = !zeroResults && intro.trim().length > 0
  const showIntroToggle = introOverflows || introExpanded
  const hasAfterFirstRow =
    Boolean(activePromo) || occasionQuickChips.length > 0 || relatedLinks.length > 0

  return (
    <div className={styles.page}>
      <nav className={styles.skipLinks} aria-label="Listing shortcuts">
        {showControls && (
          <a
            href="#listing-filters"
            className={styles.skipLink}
            data-testid="skip-to-filters"
            onClick={(e) => {
              e.preventDefault()
              setDrawerOpen(true)
            }}
          >
            Skip to filters
          </a>
        )}
        <a href="#listing-products" className={styles.skipLink} data-testid="skip-to-products">
          Skip to products
        </a>
      </nav>

      <Breadcrumbs items={breadcrumbs} />

      <header
        className={[styles.header, leadImage ? styles.headerWithLead : ""]
          .filter(Boolean)
          .join(" ")}
        data-testid={leadImage ? "theme-header" : undefined}
      >
        {leadImage && (
          <div className={styles.leadMedia}>
            <StoreImage
              src={withListingWidth(leadImage.src)}
              alt={leadImage.alt}
              width={320}
              height={320}
              sizes="(max-width: 767px) 72px, 160px"
              priority
              className={styles.leadImage}
              data-testid="theme-lead-image"
            />
          </div>
        )}
        <div className={styles.headText}>
          <h1 className={styles.title} title={headingFullQuery}>
            {heading}
          </h1>
          {showIntro && (
            <div className={styles.introWrap}>
              <p
                ref={introRef}
                id="listing-intro-text"
                className={[styles.intro, introExpanded ? "" : styles.introClamped]
                  .filter(Boolean)
                  .join(" ")}
                data-testid="listing-intro"
              >
                {intro}
              </p>
              {showIntroToggle && (
                <button
                  type="button"
                  className={styles.introToggle}
                  aria-expanded={introExpanded}
                  aria-controls="listing-intro-text"
                  onClick={() => setIntroExpanded((prev) => !prev)}
                  data-testid="listing-intro-toggle"
                >
                  {introExpanded ? "See less" : "See more"}
                </button>
              )}
            </div>
          )}
        </div>
      </header>

      {showControls && subTypeChips.length > 0 && (
        <div
          className={styles.subTypeRow}
          aria-label="Product types"
          data-testid="listing-subtype-chips"
        >
          {subTypeChips.map((chip) =>
            chip.image ? (
              <a
                key={`${chip.href}-${chip.label}`}
                href={chip.href}
                aria-current={chip.selected ? "page" : undefined}
                data-selected={chip.selected ? "true" : undefined}
                className={[
                  styles.subTypePicChip,
                  chip.selected ? styles.subTypePicChipSelected : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
              >
                <StoreImage
                  src={withListingWidth(chip.image)}
                  alt=""
                  width={28}
                  height={28}
                  loading="lazy"
                  fetchPriority="low"
                  className={styles.subTypeThumb}
                  aria-hidden="true"
                />
                <span className={styles.subTypeLabel}>{chip.label}</span>
                {typeof chip.count === "number" && (
                  <span className={styles.subTypeCount}>({chip.count})</span>
                )}
              </a>
            ) : (
              <Chip
                key={`${chip.href}-${chip.label}`}
                href={chip.href}
                count={chip.count}
                selected={chip.selected}
              >
                {chip.label}
              </Chip>
            )
          )}
        </div>
      )}

      {showControls && (
        <div
          id="listing-filters"
          tabIndex={-1}
          className={styles.filterBar}
          role="region"
          aria-label="Filter and sort products"
          data-testid="listing-filter-bar"
        >
          <div className={styles.filterButtonSlot}>
            <Button
              variant="secondary"
              size="md"
              iconLeft={<SlidersHorizontal size={16} aria-hidden="true" />}
              onClick={() => setDrawerOpen(true)}
              aria-haspopup="dialog"
              data-testid="filter-open"
            >
              <span className={styles.labelPhone}>Filters</span>
              <span className={styles.labelWide}>More filters</span>
              {activeCount > 0 ? ` (${activeCount})` : ""}
            </Button>
          </div>

          {quickChips.length > 0 && (
            <div
              className={styles.quickFilters}
              role="group"
              aria-label="Quick filters"
              data-testid="quick-filter-chips"
            >
              {quickChips.map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  aria-pressed={chip.selected}
                  aria-label={`${chip.groupLabel}: ${chip.label}${
                    chip.count !== null ? `, ${chip.count} products` : ""
                  }`}
                  data-filter-key={chip.key}
                  data-filter-value={chip.value}
                  className={[styles.quickChip, chip.selected ? styles.quickChipSelected : ""]
                    .filter(Boolean)
                    .join(" ")}
                  onClick={() =>
                    chip.key === "price"
                      ? handleSelectPrice(chip.selected ? "" : chip.value)
                      : handleToggleMulti(chip.key, chip.value)
                  }
                >
                  <span>{chip.label}</span>
                  {chip.count !== null && (
                    <span className={styles.quickChipCount} aria-hidden="true">
                      ({chip.count})
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}

          <div className={styles.resultMeta}>
            <p className={styles.resultCount} data-testid="result-count">
              {countSummary}
            </p>
            {listingFacts.length > 0 && (
              <p className={styles.factsLine} data-testid="listing-facts-strip">
                {listingFacts.map((fact, idx) => (
                  <span key={fact.id} className={styles.factItem}>
                    {idx > 0 && (
                      <span className={styles.factSep} aria-hidden="true">
                        ·
                      </span>
                    )}
                    {fact.text}
                  </span>
                ))}
              </p>
            )}
          </div>

          <div className={styles.sortSlot}>
            <span className={styles.sortLabel} aria-hidden="true">
              Sort by
            </span>
            <Listbox
              label="Sort products"
              hideLabel
              size="sm"
              alignRight
              options={availableSortOptions}
              value={currentSortValue}
              onChange={handleSortChange}
              testId="sort"
            />
          </div>
        </div>
      )}

      {activeChips.length > 0 && (
        <div className={styles.activeBar} aria-label="Active filters" data-testid="active-filters">
          {activeChips.map((chip) => (
            <Chip key={chip.id} onRemove={chip.onRemove} removeLabel={`Remove ${chip.label} filter`}>
              {chip.label}
            </Chip>
          ))}
          <Button variant="ghost" size="sm" onClick={handleClearAll} data-testid="clear-filters">
            Clear all
          </Button>
        </div>
      )}

      <div className={styles.content}>
        {!searchResult.ok ? (
          <ErrorState
            title="Could not load products"
            description={`The catalog search service did not respond. ${searchResult.error}`}
          />
        ) : zeroResults ? (
          <div className={styles.zeroResults} data-testid="zero-results">
            {zeroForQuery ? (
              <section className={styles.zeroLead} aria-label="Search help">
                <p className={styles.zeroHint}>
                  Check the spelling, use fewer words, or try one of these popular searches.
                </p>
                {trendingTerms.length > 0 && (
                  <>
                    <h2 className={styles.zeroSubheading}>Popular searches</h2>
                    <div className={styles.zeroChips} data-testid="zero-popular-searches">
                      {trendingTerms.slice(0, 8).map((term) => (
                        <Chip key={term} href={`/search?q=${encodeURIComponent(term)}`}>
                          {term}
                        </Chip>
                      ))}
                    </div>
                  </>
                )}
              </section>
            ) : (
              <EmptyState
                title="No products match these filters"
                description={
                  activeCount > 0
                    ? "Try clearing one or more active filters, or explore a popular search below."
                    : "Try one of the popular gift searches below."
                }
              >
                {activeCount > 0 && (
                  <Button variant="primary" size="md" onClick={handleClearAll}>
                    Clear all filters
                  </Button>
                )}
                <div className={styles.suggestionChips}>
                  {trendingTerms.slice(0, 6).map((term) => (
                    <Chip key={term} href={`/search?q=${encodeURIComponent(term)}`}>
                      {term}
                    </Chip>
                  ))}
                </div>
              </EmptyState>
            )}

            {popularProducts.length > 0 && (
              <section
                className={styles.popularSection}
                aria-labelledby="popular-fallback-heading"
                data-testid="zero-popular-products"
              >
                <h2 id="popular-fallback-heading" className={styles.popularHeading}>
                  {popularRowHeading(popularProducts)}
                </h2>
                {popularGridSlot}
              </section>
            )}
          </div>
        ) : (
          <div id="listing-products" tabIndex={-1} className={styles.productsArea}>
            {productGridSlot}

            {hasAfterFirstRow && (
              <div className={styles.afterFirstRow} data-testid="listing-after-first-row">
                {occasionQuickChips.length > 0 && (
                  <section
                    className={styles.railSection}
                    aria-labelledby="shop-by-occasion-heading"
                    data-testid="shop-by-occasion-rail"
                  >
                    <h2 id="shop-by-occasion-heading" className={styles.railHeading}>
                      Shop by occasion
                    </h2>
                    <div
                      className={styles.chipRow}
                      role="group"
                      aria-label="Filter by occasion"
                      data-testid="occasion-quick-chips"
                    >
                      {occasionQuickChips.map((occ) => (
                        <button
                          key={occ.slug}
                          type="button"
                          aria-pressed={occ.selected}
                          data-selected={occ.selected ? "true" : undefined}
                          className={[
                            styles.occasionChip,
                            occ.selected ? styles.occasionChipSelected : "",
                          ]
                            .filter(Boolean)
                            .join(" ")}
                          onClick={() => handleToggleMulti("occasion", occ.slug)}
                        >
                          {occ.thumb && (
                            <StoreImage
                              src={withListingWidth(occ.thumb)}
                              alt=""
                              width={28}
                              height={28}
                              loading="lazy"
                              fetchPriority="low"
                              className={styles.occasionThumb}
                              aria-hidden="true"
                            />
                          )}
                          <span className={styles.occasionLabel}>{occ.label}</span>
                          <span className={styles.occasionCount}>({occ.count})</span>
                        </button>
                      ))}
                    </div>
                  </section>
                )}

                {relatedLinks.length > 0 && (
                  <nav
                    className={styles.railSection}
                    aria-labelledby="related-themes-heading"
                    data-testid="theme-related-links"
                  >
                    <h2 id="related-themes-heading" className={styles.railHeading}>
                      Related gift ideas
                    </h2>
                    <div className={styles.chipRow}>
                      {relatedLinks.map((link) => (
                        <Chip key={link.href} href={link.href}>
                          {link.label}
                        </Chip>
                      ))}
                    </div>
                  </nav>
                )}

                {activePromo && <PromoBanner code={activePromo.code} text={activePromo.text} />}
              </div>
            )}

            <div className={styles.paginationSlot}>
              <Pagination
                page={filters.page}
                total={total}
                limit={filters.limit}
                hasMore={hasMore}
                onPageChange={handlePageChange}
                onLimitChange={handleLimitChange}
              />
            </div>
          </div>
        )}
      </div>

      {drawerOpen && (
        <Drawer
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          title="Filters"
          side="left"
          testId="filter-drawer"
          footer={
            activeCount > 0 ? (
              <Button
                variant="secondary"
                fullWidth
                onClick={() => {
                  handleClearAll()
                  setDrawerOpen(false)
                }}
              >
                Clear all filters ({activeCount})
              </Button>
            ) : (
              <Button variant="primary" fullWidth onClick={() => setDrawerOpen(false)}>
                Show {total} {total === 1 ? "result" : "results"}
              </Button>
            )
          }
        >
          <div data-testid="filter-panel">
            <FilterPanel
              facets={facets}
              filters={filters}
              lockedKeys={lockedFacetKeys}
              onToggleMulti={handleToggleMulti}
              onSelectPrice={handleSelectPrice}
            />
          </div>
        </Drawer>
      )}
    </div>
  )
}
