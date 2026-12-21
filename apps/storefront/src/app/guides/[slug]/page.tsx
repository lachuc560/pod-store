import type { Metadata } from "next"
import Link from "next/link"
import { notFound } from "next/navigation"
import { JsonLd } from "@/components/JsonLd"
import { formatFacetLabel } from "@/lib/filters"
import { loadGiftGuideBySlug } from "@/lib/guides"
import { buildArticleJsonLd, buildBreadcrumbListJsonLd } from "@/lib/jsonld"
import {
  fetchAllPublishedCatalogHits,
  getStoreName,
  getStoreOrigin,
  type SearchProductHit,
} from "@/lib/search"
import { getCatalogSiteData, getFreeShippingThresholdUsd } from "@/lib/site-data"
import type { InlineToken } from "@/lib/static-pages"
import { Breadcrumbs } from "@/ui/Breadcrumbs"
import { ProductCard } from "@/ui/ProductCard"
import { StoreImage } from "@/ui/StoreImage"
import styles from "../guides.module.css"

export const dynamic = "force-dynamic"

interface GuidePageProps {
  params: Promise<{ slug: string }>
}

export async function generateMetadata({ params }: GuidePageProps): Promise<Metadata> {
  const { slug } = await params
  const guide = loadGiftGuideBySlug(slug)
  if (!guide) {
    return { title: "Guide not found" }
  }
  return {
    title: guide.title,
    description: guide.description,
    alternates: { canonical: `/guides/${guide.slug}` },
  }
}

function renderInlineTokens(tokens: InlineToken[]) {
  return tokens.map((tok, idx) => {
    if (tok.type === "strong") {
      return <strong key={idx}>{tok.value}</strong>
    }
    if (tok.type === "link") {
      if (tok.href.startsWith("/")) {
        return (
          <Link key={idx} href={tok.href} className={styles.proseLink}>
            {tok.label}
          </Link>
        )
      }
      return (
        <a
          key={idx}
          href={tok.href}
          target="_blank"
          rel="noopener noreferrer"
          className={styles.proseLink}
        >
          {tok.label}
        </a>
      )
    }
    return <span key={idx}>{tok.value}</span>
  })
}

function matchProductsForGuideTags(
  hits: SearchProductHit[],
  tags: string[]
): SearchProductHit[] {
  if (tags.length === 0) return []
  const tagSet = new Set(tags.map((t) => t.toLowerCase()))
  const scored = hits
    .map((hit) => {
      let score = 0
      if (tagSet.has(hit.product_type.toLowerCase())) score += 2
      for (const field of [hit.recipient, hit.occasion, hit.interest, hit.style]) {
        for (const val of field || []) {
          if (tagSet.has(val.toLowerCase())) score += 2
        }
      }
      return { hit, score }
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.hit.id.localeCompare(b.hit.id))
  return scored.slice(0, 4).map((e) => e.hit)
}

export default async function GiftGuideDetailPage({ params }: GuidePageProps) {
  const { slug } = await params
  const guide = loadGiftGuideBySlug(slug)
  if (!guide) {
    notFound()
  }

  const { personalisedTypes } = getCatalogSiteData()
  const freeShippingThreshold = getFreeShippingThresholdUsd()
  const allHits = await fetchAllPublishedCatalogHits()
  const relatedProducts = matchProductsForGuideTags(allHits, guide.tags)
  const relatedHasRatings = relatedProducts.some(
    (p) => (p.rating_count ?? p.review_count ?? 0) > 0 && (p.rating_avg ?? p.rating ?? 0) > 0
  )

  // Same rule as static pages: the owner-review notice is for development builds only.
  const showDraftNotice =
    guide.isDraft && Boolean(guide.draftNotice) && process.env.NODE_ENV !== "production"

  const origin = getStoreOrigin()
  const storeName = getStoreName()
  const path = `/guides/${guide.slug}`
  const breadcrumbs = [
    { label: "Home", href: "/" },
    { label: "Gift guides", href: "/guides" },
    { label: guide.title },
  ]

  return (
    <article className={styles.articlePage} data-testid="guide-detail-page">
      <JsonLd data={buildBreadcrumbListJsonLd(breadcrumbs, origin, path)} />
      <JsonLd
        data={buildArticleJsonLd({
          title: guide.title,
          description: guide.description,
          datePublished: guide.date,
          url: path,
          image: guide.cover,
          storeName,
          origin,
        })}
      />

      <Breadcrumbs items={breadcrumbs} />

      <header className={styles.header}>
        {showDraftNotice && (
          <p className={styles.draftBanner} data-testid="guide-draft-notice">
            {guide.draftNotice}
          </p>
        )}
        <h1 className={styles.title}>{guide.title}</h1>
        <p className={styles.subtitle}>{guide.description}</p>
        <div className={styles.metaRow}>
          <time dateTime={guide.date}>{guide.date}</time>
          {guide.tags.map((tag) => (
            <span key={tag} className={styles.tagPill}>
              {formatFacetLabel(tag)}
            </span>
          ))}
        </div>
      </header>

      <div className={styles.articleCoverWrap}>
        <StoreImage
          src={guide.cover}
          alt={guide.coverAlt}
          width={880}
          height={440}
          sizes="(max-width: 989px) 92vw, 880px"
          priority
          className={styles.articleCover}
        />
      </div>

      <div className={styles.prose}>
        {guide.blocks.map((block, idx) => {
          if (block.type === "h2") return <h2 key={idx}>{block.text}</h2>
          if (block.type === "h3") return <h3 key={idx}>{block.text}</h3>
          if (block.type === "ul") {
            return (
              <ul key={idx}>
                {block.items.map((item, j) => (
                  <li key={j}>{renderInlineTokens(item)}</li>
                ))}
              </ul>
            )
          }
          return <p key={idx}>{renderInlineTokens(block.tokens)}</p>
        })}
      </div>

      {relatedProducts.length > 0 && (
        <section
          className={styles.relatedSection}
          aria-labelledby="guide-related-heading"
          data-testid="guide-related-products"
        >
          <h2 id="guide-related-heading" className={styles.relatedHeading}>
            Related personalized gifts
          </h2>
          <div className={styles.productGrid}>
            {relatedProducts.map((product) => (
              <ProductCard
                key={product.id}
                product={product}
                reserveRatingSlot={relatedHasRatings}
                freeShippingThreshold={freeShippingThreshold}
                isPersonalised={
                  product.is_personalised ?? Boolean(personalisedTypes[product.product_type])
                }
              />
            ))}
          </div>
        </section>
      )}
    </article>
  )
}
