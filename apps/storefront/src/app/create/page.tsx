import { ArrowRight, Camera } from "lucide-react"
import type { Metadata } from "next"
import Link from "next/link"
import { JsonLd } from "@/components/JsonLd"
import {
  buildCreateStudioTypes,
  createStudioHref,
  resolveCreateSelection,
} from "@/lib/create-studio"
import { formatPriceUsd } from "@/lib/filters"
import { buildBreadcrumbListJsonLd } from "@/lib/jsonld"
import { buildPersonalisedCreateTypes } from "@/lib/mega-menu"
import { fetchAllPublishedCatalogHits, getStoreOrigin } from "@/lib/search"
import { getCatalogSiteData } from "@/lib/site-data"
import { Breadcrumbs, EmptyState, LinkButton, StoreImage } from "@/ui"
import { CreateStudio } from "./CreateStudio"
import styles from "./page.module.css"

export const dynamic = "force-dynamic"
export const fetchCache = "default-cache"

interface CreatePageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

export async function generateMetadata({ searchParams }: CreatePageProps): Promise<Metadata> {
  const params = await searchParams
  return {
    title: "Create your own personalized gift",
    description:
      "Pick a product, add your own photo or your names and dates, preview it live, and order it printed for US delivery.",
    alternates: { canonical: "/create" },
    robots: params.type || params.design ? { index: false, follow: true } : undefined,
  }
}

export default async function CreateYourOwnPage({ searchParams }: CreatePageProps) {
  const { categories, personalisedTypes } = getCatalogSiteData()
  const hits = await fetchAllPublishedCatalogHits()
  // Photo products have their own row, so these cards show what the ready designs look like.
  const cards = buildPersonalisedCreateTypes(
    categories.groups,
    personalisedTypes,
    hits.filter((h) => !h.accepts_photo)
  )

  const breadcrumbs = [{ label: "Home", href: "/" }, { label: "Create your own" }]
  const origin = getStoreOrigin()
  const studioTypes = buildCreateStudioTypes(categories.groups, hits)
  const selection = resolveCreateSelection(studioTypes, await searchParams)
  const photoStarts = studioTypes.flatMap((t) =>
    t.hits.filter((h) => h.accepts_photo).map((hit) => ({ type: t, hit }))
  )
  const designStartHref = (type: string) =>
    createStudioHref(
      type,
      studioTypes.find((t) => t.type === type)?.hits.find((h) => !h.accepts_photo)?.handle
    )
  // The single primary action on this page: start with your own photo when the catalogue has a
  // product for it, otherwise with the first product type.
  const leadHref = photoStarts[0]
    ? createStudioHref(photoStarts[0].type.type, photoStarts[0].hit.handle)
    : studioTypes[0]
      ? createStudioHref(studioTypes[0].type)
      : null

  return (
    <div className={styles.page} data-testid="create-page">
      <JsonLd data={buildBreadcrumbListJsonLd(breadcrumbs, origin, "/create")} />

      <Breadcrumbs items={breadcrumbs} />

      <section
        className={selection ? styles.heroCompact : styles.hero}
        aria-labelledby="create-page-heading"
      >
        <h1 id="create-page-heading" className={styles.heroTitle}>
          Create your own personalized gift
        </h1>
        {!selection && (
          <p className={styles.heroSub}>
            Pick a product, add your own photo or type names and dates, and see the exact layout
            before you order.
          </p>
        )}
        {!selection && leadHref && (
          <div className={styles.heroActions}>
            <LinkButton
              href={leadHref}
              variant="primary"
              size="lg"
              iconRight={<ArrowRight size={16} aria-hidden="true" />}
              data-testid="create-lead-cta"
            >
              {photoStarts.length > 0 ? "Start with your photo" : "Start designing"}
            </LinkButton>
          </div>
        )}
      </section>

      {selection && <CreateStudio types={studioTypes} selection={selection} />}

      {!selection && photoStarts.length > 0 && (
        <section className={styles.section} aria-labelledby="create-photo-heading">
          <h2 id="create-photo-heading" className={styles.sectionTitle}>
            Use your own photo
          </h2>
          <ul className={styles.photoGrid} data-testid="create-photo-grid">
            {photoStarts.map(({ type, hit }) => (
              <li key={hit.id}>
                <Link href={createStudioHref(type.type, hit.handle)} className={styles.photoCard}>
                  <span className={styles.media}>
                    <StoreImage
                      src={hit.thumbnail as string}
                      alt=""
                      width={420}
                      height={420}
                      sizes="(max-width: 767px) 46vw, 230px"
                      className={styles.image}
                    />
                  </span>
                  <span className={styles.photoCardBody}>
                    <span className={styles.photoCardName}>
                      <Camera size={16} aria-hidden="true" />
                      {hit.title}
                    </span>
                    <span className={styles.count}>From {formatPriceUsd(hit.price_min)}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {selection ? null : cards.length === 0 ? (
        <EmptyState
          title="Personalized product types are unavailable right now"
          description="Browse the full catalog to explore ready-to-print gifts and apparel."
        >
          <LinkButton href="/search" variant="primary" size="md">
            Browse full catalog
          </LinkButton>
        </EmptyState>
      ) : (
        <section className={styles.section} aria-labelledby="create-types-heading">
          <h2 id="create-types-heading" className={styles.sectionTitle}>
            Or start from a design
          </h2>
          <div className={styles.grid} data-testid="create-types-grid">
            {cards.map((card, idx) => (
              <article key={card.type} className={styles.card} data-testid="create-type-card">
                <Link
                  href={designStartHref(card.type)}
                  className={styles.mediaLink}
                  aria-label={card.name}
                >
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
                  <h3 className={styles.cardTitle}>{card.name}</h3>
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
                      href={designStartHref(card.type)}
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
