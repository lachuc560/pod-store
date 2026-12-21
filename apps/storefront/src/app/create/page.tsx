import { ArrowRight } from "lucide-react"
import type { Metadata } from "next"
import Link from "next/link"
import { JsonLd } from "@/components/JsonLd"
import { formatPriceUsd } from "@/lib/filters"
import { buildBreadcrumbListJsonLd } from "@/lib/jsonld"
import { buildPersonalisedCreateTypes } from "@/lib/mega-menu"
import { fetchAllPublishedCatalogHits, getStoreOrigin } from "@/lib/search"
import { getCatalogSiteData } from "@/lib/site-data"
import { Breadcrumbs, EmptyState, LinkButton, StoreImage } from "@/ui"
import styles from "./page.module.css"

export const dynamic = "force-dynamic"
export const fetchCache = "default-cache"

export const metadata: Metadata = {
  title: "Create your own personalized gift",
  description:
    "Pick a customizable product type, preview your names and dates live on the product, and order printed to order for US delivery.",
  alternates: {
    canonical: "/create",
  },
}

export default async function CreateYourOwnPage() {
  const { categories, personalisedTypes } = getCatalogSiteData()
  const hits = await fetchAllPublishedCatalogHits()
  const cards = buildPersonalisedCreateTypes(categories.groups, personalisedTypes, hits)

  const breadcrumbs = [{ label: "Home", href: "/" }, { label: "Create your own" }]
  const origin = getStoreOrigin()
  // The single primary action on this page: start from the first type's top pick when the
  // catalogue has one, otherwise from that type's designs.
  const leadCard = cards[0]
  const leadHref = leadCard ? (leadCard.sampleProductHref ?? leadCard.href) : null

  return (
    <div className={styles.page} data-testid="create-page">
      <JsonLd data={buildBreadcrumbListJsonLd(breadcrumbs, origin, "/create")} />

      <Breadcrumbs items={breadcrumbs} />

      <section className={styles.hero} aria-labelledby="create-page-heading">
        <h1 id="create-page-heading" className={styles.heroTitle}>
          Create your own personalized gift
        </h1>
        <p className={styles.heroSub}>
          Choose a product type below to browse designs with live preview. Type names, dates, or
          short messages and see the exact layout before adding to cart.
        </p>
        {leadCard && leadHref && (
          <div className={styles.heroActions}>
            <LinkButton
              href={leadHref}
              variant="primary"
              size="lg"
              iconRight={<ArrowRight size={16} aria-hidden="true" />}
              data-testid="create-lead-cta"
            >
              {leadCard.sampleProductHref
                ? `Personalize our top ${leadCard.name.toLowerCase()} pick`
                : `Browse ${leadCard.name.toLowerCase()}`}
            </LinkButton>
          </div>
        )}
      </section>

      {cards.length === 0 ? (
        <EmptyState
          title="Personalized product types are unavailable right now"
          description="Browse the full catalog to explore ready-to-print gifts and apparel."
        >
          <LinkButton href="/search" variant="primary" size="md">
            Browse full catalog
          </LinkButton>
        </EmptyState>
      ) : (
        <section aria-label="Personalizable product types">
          <div className={styles.grid} data-testid="create-types-grid">
            {cards.map((card, idx) => (
              <article key={card.type} className={styles.card} data-testid="create-type-card">
                <Link href={card.href} className={styles.mediaLink} aria-label={card.name}>
                  <div className={styles.media}>
                    <StoreImage
                      src={card.image}
                      alt={card.imageAlt}
                      width={420}
                      height={420}
                      sizes="(max-width: 767px) 46vw, 280px"
                      priority={idx < 2}
                      className={styles.image}
                    />
                  </div>
                </Link>

                <div className={styles.body}>
                  <p className={styles.groupTag}>{card.groupName}</p>
                  <h2 className={styles.cardTitle}>{card.name}</h2>
                  <div className={styles.metaRow}>
                    <span className={styles.price} data-testid="create-type-price">
                      From {formatPriceUsd(card.startingPrice)}
                    </span>
                    <span className={styles.count}>
                      {card.count} {card.count === 1 ? "design" : "designs"}
                    </span>
                  </div>

                  <div className={styles.cardActions}>
                    <LinkButton
                      href={card.href}
                      variant="secondary"
                      size="md"
                      fullWidth
                    >
                      Choose a design<span className="sr-only">: {card.name}</span>
                    </LinkButton>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
