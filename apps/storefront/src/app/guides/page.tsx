import { BookOpen } from "lucide-react"
import type { Metadata } from "next"
import Link from "next/link"
import { JsonLd } from "@/components/JsonLd"
import { formatFacetLabel } from "@/lib/filters"
import { loadAllGiftGuides } from "@/lib/guides"
import { buildBreadcrumbListJsonLd } from "@/lib/jsonld"
import { getStoreOrigin } from "@/lib/search"
import { Breadcrumbs } from "@/ui/Breadcrumbs"
import { LinkButton } from "@/ui/Button"
import { EmptyState } from "@/ui/EmptyState"
import { StoreImage } from "@/ui/StoreImage"
import styles from "./guides.module.css"

export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "Gift guides",
  description:
    "Short practical guides to choosing personalized keepsakes, comparing print materials, and checking custom wording before ordering.",
  alternates: { canonical: "/guides" },
}

export default function GiftGuidesIndexPage() {
  const guides = loadAllGiftGuides()
  const breadcrumbs = [{ label: "Home", href: "/" }, { label: "Gift guides" }]

  return (
    <div className={styles.page} data-testid="guides-index-page">
      <JsonLd data={buildBreadcrumbListJsonLd(breadcrumbs, getStoreOrigin(), "/guides")} />
      <Breadcrumbs items={breadcrumbs} />

      <header className={styles.header}>
        <h1 className={styles.title}>Gift guides</h1>
        <p className={styles.subtitle}>
          Short checklists for choosing custom keepsakes, matching print materials to the occasion,
          and checking names and photos before checkout.
        </p>
      </header>

      {guides.length === 0 ? (
        <EmptyState
          icon={<BookOpen size={36} aria-hidden="true" />}
          title="No gift guides published yet"
          description="Browse our personalized keepsakes, mugs, and home decor while we prepare new guides."
        >
          <LinkButton href="/shop/personalized-gifts" variant="primary" size="lg">
            Browse personalized gifts
          </LinkButton>
        </EmptyState>
      ) : (
        <div className={styles.grid} data-testid="guides-grid">
          {guides.map((guide) => (
            <Link
              key={guide.slug}
              href={`/guides/${guide.slug}`}
              className={styles.card}
              data-testid="guide-card"
            >
              <div className={styles.coverWrap}>
                <StoreImage
                  src={guide.cover}
                  alt={guide.coverAlt}
                  width={480}
                  height={300}
                  sizes="(max-width: 767px) 92vw, 360px"
                  className={styles.cover}
                />
              </div>
              <div className={styles.cardBody}>
                <span className={styles.cardDate}>{guide.date}</span>
                <h2 className={styles.cardTitle}>{guide.title}</h2>
                <p className={styles.cardDesc}>{guide.description}</p>
                {guide.tags.length > 0 && (
                  <div className={styles.tagRow}>
                    {guide.tags.map((tag) => (
                      <span key={tag} className={styles.tagPill}>
                        {formatFacetLabel(tag)}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  )
}
