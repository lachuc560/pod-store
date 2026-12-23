import { ArrowRight, Check } from "lucide-react"
import type { Metadata } from "next"
import { cookies } from "next/headers"
import { preload } from "react-dom"
import { HomePickedForYou } from "@/components/HomePickedForYou"
import { HomeReviewsSection } from "@/components/HomeReviewsSection"
import { JsonLd } from "@/components/JsonLd"
import { SeasonalCountdown } from "@/components/SeasonalCountdown"
import { COUNTRY_COOKIE_NAME } from "@/lib/cookie-options"
import { formatFacetLabel } from "@/lib/filters"
import { loadAllGiftGuides } from "@/lib/guides"
import { getPassedHolidayNote, getStoreHolidayCutoffView } from "@/lib/holiday-server"
import {
  buildProductTypeTiles,
  dedupeProductsByDesign,
  resolveThemedGiftBlocks,
} from "@/lib/home-visibility"
import { warmLocalImageAvif } from "@/lib/image-cache"
import { buildOrganizationJsonLd, buildWebSiteJsonLd } from "@/lib/jsonld"
import { buildLiveTopicTiles } from "@/lib/mega-menu"
import {
  fetchAllPublishedCatalogHits,
  fetchRecentApprovedReviews,
  getStoreName,
  getStoreOrigin,
  searchCatalog,
} from "@/lib/search"
import {
  getCatalogSiteData,
  getFreeShippingThresholdUsd,
  isSeasonalActive,
} from "@/lib/site-data"
import { LinkButton } from "@/ui/Button"
import { Chip } from "@/ui/Chip"
import { ErrorState } from "@/ui/ErrorState"
import { ProductCard } from "@/ui/ProductCard"
import { StoreImage } from "@/ui/StoreImage"
import styles from "./page.module.css"

export const dynamic = "force-dynamic"
export const fetchCache = "default-cache"

export const metadata: Metadata = {
  title: `${getStoreName()} | Personalized Gifts, Apparel, and Home Decor`,
  description:
    "Shop personalized ornaments, custom mugs, acrylic plaques, printed apparel, and home decor made to order for US shoppers.",
  alternates: {
    canonical: "/",
  },
}

export default async function HomePage() {
  const { categories, facets: facetConfig, site, home, personalisedTypes } = getCatalogSiteData()
  const freeShippingThreshold = getFreeShippingThresholdUsd()
  let country = "US"
  try {
    const cookieStore = await cookies()
    country = cookieStore.get(COUNTRY_COOKIE_NAME)?.value || "US"
  } catch {
    country = "US"
  }

  const [newestResult, catalogResult, allHits, recentReviews] = await Promise.all([
    searchCatalog({ sort: "newest", limit: 16, country }),
    searchCatalog({ limit: 20, country }),
    fetchAllPublishedCatalogHits(),
    fetchRecentApprovedReviews(3),
  ])

  const now = new Date()
  const seasonalOpen = isSeasonalActive(site.seasonal, now)
  // Holiday cut-off from the same delivery estimates the listing chip and product card use.
  const estimates = catalogResult.ok ? catalogResult.data.hits.map((h) => h.delivery_estimate) : []
  const holidayCutoff = getStoreHolidayCutoffView(estimates, now)
  const passedHolidayNote = holidayCutoff ? null : getPassedHolidayNote(estimates)
  const includeDemoCatalog = process.env.DEMO_CATALOG === "1"
  const liveTopics = buildLiveTopicTiles(site.topics, allHits, { includeDemoCatalog })
  const productTypeTiles = buildProductTypeTiles(categories, allHits)

  // Warm and preload the above-the-fold hero image at 480w for the full-width phone hero
  // (about 358 CSS px wide at 390px); desktop uses 640w via <picture>.
  const heroImg = seasonalOpen ? site.seasonal.image : liveTopics[0]?.image
  const isLocalHeroRaster = Boolean(
    heroImg && /^\/img\/.+\.(?:jpe?g|png|webp)$/i.test(heroImg) && !heroImg.includes("?")
  )
  const heroMobileSrc = isLocalHeroRaster ? `${heroImg}?w=480` : heroImg
  const heroDesktopSrc = isLocalHeroRaster ? `${heroImg}?w=640` : heroImg
  if (isLocalHeroRaster && heroImg && heroMobileSrc) {
    preload(heroMobileSrc, { as: "image", fetchPriority: "high" })
    await warmLocalImageAvif(heroImg, 480)
  }

  const newThisWeek = newestResult.ok
    ? dedupeProductsByDesign(newestResult.data.hits, 6)
    : []
  const newRowHasRatings = newThisWeek.some(
    (p) => (p.rating_count ?? p.review_count ?? 0) > 0 && (p.rating_avg ?? p.rating ?? 0) > 0
  )

  const themedBlocks = resolveThemedGiftBlocks(home, allHits)

  const showHomeReviews =
    recentReviews.total_approved >= 3 && recentReviews.reviews.length >= 3

  const liveFacets = catalogResult.ok ? catalogResult.data.facets : {}
  const recipientCounts = liveFacets.recipient || {}
  const occasionCounts = liveFacets.occasion || {}
  const interestCounts = liveFacets.interest || {}

  const liveRecipients = site.recipients.filter(
    (rec) => !catalogResult.ok || (recipientCounts[rec.slug] ?? 0) > 0
  )

  const occasionTiles = facetConfig.occasion
    .map((slug) => {
      const count = occasionCounts[slug] ?? 0
      const matchHit = allHits.find(
        (h) => Array.isArray(h.occasion) && h.occasion.includes(slug) && Boolean(h.thumbnail)
      )
      return {
        slug,
        label: formatFacetLabel(slug),
        count,
        image: matchHit?.thumbnail || null,
      }
    })
    .filter((entry) => entry.count > 0)

  const interestItems = facetConfig.interest
    .map((slug) => ({ slug, count: interestCounts[slug] ?? 0 }))
    .filter((entry) => (!catalogResult.ok ? true : entry.count > 0))

  const latestGuides = loadAllGiftGuides().slice(0, 3)

  const storeName = getStoreName()
  const origin = getStoreOrigin()

  return (
    <div className={styles.page}>
      <JsonLd data={buildOrganizationJsonLd({ storeName, origin })} />
      <JsonLd data={buildWebSiteJsonLd({ storeName, origin })} />

      {/* 1. Seasonal hero with CTA (above the fold on phones and desktop) */}
      {seasonalOpen ? (
        <section
          className={styles.seasonalBlock}
          aria-labelledby="home-lead-heading"
          data-testid="home-seasonal-block"
        >
          <div className={styles.seasonalCopy}>
            <span className={styles.seasonalBadge}>{holidayCutoff ? site.seasonal.badge : site.seasonal.evergreen ? site.seasonal.badge : "Holiday gifts"}</span>
            <h1 id="home-lead-heading" className={styles.heroTitle}>
              {site.seasonal.heading}
            </h1>
            <p className={styles.heroSubtitle}>{site.seasonal.subheading}</p>
            {passedHolidayNote && (
              <p className={styles.countdownCutoffLine} data-testid="seasonal-cutoff-passed">
                {passedHolidayNote}
              </p>
            )}
            {holidayCutoff && (
              <SeasonalCountdown
                endDate={holidayCutoff.deadlineIso}
                endDateLabel={holidayCutoff.text}
                initialNowMs={now.getTime()}
              />
            )}
            <div className={styles.heroActions}>
              <LinkButton href={site.seasonal.ctaHref} variant="primary" size="lg">
                {site.seasonal.ctaLabel}
              </LinkButton>
              <LinkButton href={site.seasonal.secondaryHref} variant="secondary" size="lg">
                {site.seasonal.secondaryLabel}
              </LinkButton>
            </div>
          </div>

          <div className={styles.seasonalMedia}>
            <picture>
              {isLocalHeroRaster && heroDesktopSrc && (
                <source media="(min-width: 768px)" srcSet={heroDesktopSrc} />
              )}
              <StoreImage
                src={heroMobileSrc || site.seasonal.image}
                alt={site.seasonal.imageAlt}
                width={480}
                height={480}
                sizes="(max-width: 767px) 92vw, 420px"
                priority
                loading="eager"
                fetchPriority="high"
                className={styles.seasonalImage}
              />
            </picture>
          </div>
        </section>
      ) : (
        <section className={styles.seasonalBlock} aria-labelledby="home-lead-heading">
          <div className={styles.seasonalCopy}>
            <h1 id="home-lead-heading" className={styles.heroTitle}>
              Personalized gifts made to order
            </h1>
            <p className={styles.heroSubtitle}>
              Custom keepsakes, printed apparel, and home decor with live preview before you buy.
            </p>
            <div className={styles.heroActions}>
              <LinkButton href="/shop/personalized-gifts" variant="primary" size="lg">
                Shop personalized gifts
              </LinkButton>
            </div>
          </div>
        </section>
      )}

      {/* 2. Compact circular category strip */}
      {liveTopics.length > 0 && (
        <section className={styles.topicsSection} aria-label="Browse by topic">
          <div className={styles.topicsStrip} data-testid="home-topic-tiles">
            {liveTopics.map((topic) => (
              <a key={topic.slug} href={topic.href} className={styles.topicTile}>
                <span className={styles.topicImageWrap}>
                  <StoreImage
                    src={topic.image}
                    alt={topic.imageAlt}
                    width={96}
                    height={96}
                    sizes="82px"
                    loading="lazy"
                    fetchPriority="low"
                    className={styles.topicImage}
                  />
                </span>
                <span className={styles.topicLabel}>{topic.label}</span>
              </a>
            ))}
          </div>
        </section>
      )}

      {!newestResult.ok && (
        <ErrorState
          title="Store backend is unavailable"
          description={`We could not load the latest catalog items right now. ${newestResult.error}`}
        />
      )}

      {/* 3. Bestsellers (deduplicated: one card per design; 2 cols on phones, 5 from 990px) */}
      {newThisWeek.length > 0 && (
        <section className={styles.section} aria-labelledby="bestsellers-heading">
          <div className={styles.sectionHeader}>
            <div className={styles.sectionTitleGroup}>
              <h2 id="bestsellers-heading" className={styles.sectionTitle}>
                Bestsellers
              </h2>
              <p className={styles.sectionSub}>
                Popular gift designs printed to order with clear US arrival dates.
              </p>
            </div>
            <a href="/search?sort=newest" className={styles.sectionLink}>
              <span>View all products</span>
              <ArrowRight size={16} aria-hidden="true" />
            </a>
          </div>
          <div className={styles.productGrid} data-testid="home-product-row">
            {newThisWeek.map((product) => (
              <ProductCard
                key={product.id}
                product={product}
                reserveRatingSlot={newRowHasRatings}
                freeShippingThreshold={freeShippingThreshold}
                isPersonalised={
                  product.is_personalised ?? Boolean(personalisedTypes[product.product_type])
                }
              />
            ))}
          </div>
        </section>
      )}

      {/* 4. What are you shopping for? Recipient and occasion tiles */}
      {(liveRecipients.length > 0 || occasionTiles.length > 0) && (
        <section
          className={styles.recipientsBand}
          aria-labelledby="what-shopping-for-heading"
          data-testid="home-recipient-occasion"
        >
          <div className={styles.section}>
            <div className={styles.sectionHeader}>
              <div className={styles.sectionTitleGroup}>
                <h2 id="what-shopping-for-heading" className={styles.sectionTitle}>
                  What are you shopping for?
                </h2>
                <p className={styles.sectionSub}>
                  Start with the person or occasion and narrow down in two taps.
                </p>
              </div>
              <a href="/search" className={styles.sectionLink}>
                <span>Browse full catalog</span>
                <ArrowRight size={16} aria-hidden="true" />
              </a>
            </div>

            {liveRecipients.length > 0 && (
              <div className={styles.recipientGrid}>
                {liveRecipients.map((recipient) => (
                  <a
                    key={recipient.slug}
                    href={recipient.href}
                    className={styles.recipientTile}
                  >
                    <StoreImage
                      src={recipient.image}
                      alt={recipient.imageAlt}
                      width={96}
                      height={96}
                      loading="lazy"
                      className={styles.recipientThumb}
                    />
                    <span className={styles.recipientText}>
                      <span className={styles.recipientLabel}>{recipient.label}</span>
                      <span className={styles.recipientCaption}>{recipient.caption}</span>
                    </span>
                  </a>
                ))}
              </div>
            )}

            {occasionTiles.length > 0 && (
              <>
                <h3 className={styles.occasionSubHeading}>By occasion</h3>
                <div className={styles.occasionTileRow}>
                  {occasionTiles.map((occ) => (
                    <a
                      key={occ.slug}
                      href={`/explore/${occ.slug}`}
                      className={styles.occasionTile}
                    >
                      {occ.image && (
                        <StoreImage
                          src={occ.image}
                          alt=""
                          width={40}
                          height={40}
                          loading="lazy"
                          className={styles.occasionTileImg}
                          aria-hidden="true"
                        />
                      )}
                      <span className={styles.occasionTileText}>
                        <span className={styles.occasionTileName}>{occ.label}</span>
                        <span className={styles.occasionTileCount}>
                          {occ.count} {occ.count === 1 ? "item" : "items"}
                        </span>
                      </span>
                    </a>
                  ))}
                </div>
              </>
            )}
          </div>
        </section>
      )}

      {/* 5. Two themed gift blocks (compact 4-card horizontal row on phones; lead picture + 2 cards on desktop) */}
      {themedBlocks.length > 0 && (
        <section
          className={styles.section}
          aria-label="Themed gift ideas"
          data-testid="home-themed-blocks"
        >
          <div className={styles.themedGrid}>
            {themedBlocks.map((block) => {
              const blockCards = block.compactProducts.length > 0 ? block.compactProducts : block.products
              const blockHasRatings = blockCards.some(
                (p) =>
                  (p.rating_count ?? p.review_count ?? 0) > 0 &&
                  (p.rating_avg ?? p.rating ?? 0) > 0
              )
              return (
                <article
                  key={block.id}
                  className={styles.themedBlock}
                  data-testid={`themed-block-${block.id}`}
                >
                  <div className={styles.themedTop}>
                    <div className={styles.themedLeadWrap}>
                      <StoreImage
                        src={block.leadImage}
                        alt={block.leadImageAlt}
                        width={96}
                        height={96}
                        sizes="96px"
                        loading="lazy"
                        className={styles.themedLeadImg}
                      />
                    </div>
                    <div className={styles.themedCopy}>
                      <div className={styles.themedHeadRow}>
                        <h2 className={styles.themedTitle}>{block.title}</h2>
                        <a
                          href={block.href}
                          className={`${styles.sectionLink} ${styles.themedLinkMobile}`}
                          aria-label={block.linkLabel}
                          data-testid={`themed-shop-all-${block.id}`}
                        >
                          <span>Shop all</span>
                          <ArrowRight size={16} aria-hidden="true" />
                        </a>
                      </div>
                      <p className={styles.themedSub}>{block.subtitle}</p>
                      <a
                        href={block.href}
                        className={`${styles.sectionLink} ${styles.themedLinkDesktop}`}
                      >
                        <span>{block.linkLabel}</span>
                        <ArrowRight size={16} aria-hidden="true" />
                      </a>
                    </div>
                  </div>
                  <div
                    className={styles.themedProducts}
                    data-testid={`themed-products-${block.id}`}
                  >
                    {blockCards.map((product) => (
                      <div key={product.id} className={styles.themedProductCard}>
                        <ProductCard
                          product={product}
                          reserveRatingSlot={blockHasRatings}
                          freeShippingThreshold={freeShippingThreshold}
                          hideWishlist
                          isPersonalised={
                            product.is_personalised ??
                            Boolean(personalisedTypes[product.product_type])
                          }
                        />
                      </div>
                    ))}
                  </div>
                </article>
              )
            })}
          </div>
        </section>
      )}

      {/* 6. Picked for you (from recently viewed; hidden for a first visit) */}
      <HomePickedForYou
        freeShippingThreshold={freeShippingThreshold}
        personalisedTypes={personalisedTypes}
      />

      {/* 7 & 8. Second product-type grid and interest tags sit behind "Browse all" links */}
      {(productTypeTiles.length >= 2 || interestItems.length > 0) && (
        <section
          className={styles.browseAllSection}
          aria-label="Browse all categories and interests"
          data-testid="home-browse-all"
        >
          {productTypeTiles.length >= 2 && (
            <details
              className={styles.browseDisclosure}
              data-testid="home-product-type-tiles"
            >
              <summary
                className={styles.browseSummary}
                data-testid="browse-all-types-link"
              >
                <span className={styles.browseSummaryText}>
                  <strong>Browse all product types</strong>
                  <span className={styles.browseCount}>{productTypeTiles.length} categories</span>
                </span>
                <ArrowRight size={16} aria-hidden="true" />
              </summary>
              <div className={styles.browseBody}>
                <div className={styles.typeStrip}>
                  {productTypeTiles.map((tile) => (
                    <a key={tile.type} href={tile.href} className={styles.typeCard}>
                      <span className={styles.typeThumbWrap}>
                        <StoreImage
                          src={tile.image}
                          alt={tile.imageAlt}
                          width={164}
                          height={164}
                          sizes="164px"
                          loading="lazy"
                          fetchPriority="low"
                          className={styles.typeThumb}
                        />
                      </span>
                      <span className={styles.typeName}>{tile.name}</span>
                      <span className={styles.typeCount}>
                        {tile.count} {tile.count === 1 ? "design" : "designs"}
                      </span>
                    </a>
                  ))}
                </div>
                <a href="/search" className={styles.sectionLink}>
                  <span>Browse all products</span>
                  <ArrowRight size={16} aria-hidden="true" />
                </a>
              </div>
            </details>
          )}

          {interestItems.length > 0 && (
            <details
              className={styles.browseDisclosure}
              data-testid="home-interest-chips"
            >
              <summary
                className={styles.browseSummary}
                data-testid="browse-all-interests-link"
              >
                <span className={styles.browseSummaryText}>
                  <strong>Browse all interests</strong>
                  <span className={styles.browseCount}>{interestItems.length} themes</span>
                </span>
                <ArrowRight size={16} aria-hidden="true" />
              </summary>
              <div className={styles.browseBody}>
                <div className={styles.chipRow}>
                  {interestItems.map((item) => (
                    <Chip
                      key={item.slug}
                      href={`/explore/${item.slug}`}
                      count={item.count > 0 ? item.count : undefined}
                    >
                      {formatFacetLabel(item.slug)}
                    </Chip>
                  ))}
                </div>
              </div>
            </details>
          )}
        </section>
      )}

      {/* 9. Customer reviews (T09, real/demo-aware only, shown when >= 3 approved reviews exist) */}
      {showHomeReviews && <HomeReviewsSection reviews={recentReviews.reviews} />}

      {/* 10. Latest gift guides */}
      {latestGuides.length > 0 && (
        <section
          className={styles.section}
          aria-labelledby="latest-guides-heading"
          data-testid="home-gift-guides"
        >
          <div className={styles.sectionHeader}>
            <div className={styles.sectionTitleGroup}>
              <h2 id="latest-guides-heading" className={styles.sectionTitle}>
                Latest gift guides
              </h2>
              <p className={styles.sectionSub}>
                Short checklists for choosing materials, lettering, and photo keepsakes.
              </p>
            </div>
            <a href="/guides" className={styles.sectionLink}>
              <span>Read all gift guides</span>
              <ArrowRight size={16} aria-hidden="true" />
            </a>
          </div>
          <div className={styles.guidesGrid}>
            {latestGuides.map((guide) => (
              <a
                key={guide.slug}
                href={`/guides/${guide.slug}`}
                className={styles.guideCard}
              >
                <div className={styles.guideCoverWrap}>
                  <StoreImage
                    src={guide.cover}
                    alt={guide.coverAlt}
                    width={420}
                    height={262}
                    sizes="(max-width: 767px) 92vw, 380px"
                    loading="lazy"
                    className={styles.guideCover}
                  />
                </div>
                <div className={styles.guideBody}>
                  <span className={styles.guideDate}>{guide.date}</span>
                  <h3 className={styles.guideTitle}>{guide.title}</h3>
                  <p className={styles.guideExcerpt}>{guide.description}</p>
                </div>
              </a>
            ))}
          </div>
        </section>
      )}

      {/* 11. Short brand story block from data/site.json */}
      {site.brandStory && site.brandStory.heading && site.brandStory.body && (
        <section
          className={styles.brandStoryBand}
          aria-labelledby="brand-story-heading"
          data-testid="home-brand-story"
          data-unconfirmed={site.brandStory.placeholder ? "true" : undefined}
        >
          <div className={styles.brandStoryCopy}>
            <h2 id="brand-story-heading" className={styles.sectionTitle}>
              {site.brandStory.heading}
            </h2>
            <p className={styles.brandStoryBody}>{site.brandStory.body}</p>
            {site.brandStory.ctaLabel && site.brandStory.ctaHref && (
              <LinkButton href={site.brandStory.ctaHref} variant="secondary" size="md">
                {site.brandStory.ctaLabel}
              </LinkButton>
            )}
          </div>
          {Array.isArray(site.brandStory.points) && site.brandStory.points.length > 0 && (
            <ul className={styles.brandStoryPoints}>
              {site.brandStory.points.map((point) => (
                <li key={point} className={styles.brandStoryPoint}>
                  <Check size={16} className={styles.brandStoryIcon} aria-hidden="true" />
                  <span>{point}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  )
}
