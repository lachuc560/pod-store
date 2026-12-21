import type { Metadata } from "next"
import {
  fetchBestsellerHits,
  ProductRowSection,
  readShopperCountry,
} from "@/components/ProductRowSection"
import { getCatalogSiteData } from "@/lib/site-data"
import { LinkButton } from "@/ui/Button"
import styles from "./not-found.module.css"

export const metadata: Metadata = {
  title: "Page not found",
  robots: { index: false, follow: true },
}

/**
 * lucide "search" geometry drawn inline. The root not-found boundary is rendered into every
 * page's payload, so it must not pull client modules (next/link, lucide's client Icon) into
 * the startup JavaScript of every route.
 */
function SearchIcon() {
  return (
    <svg
      width={18}
      height={18}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m21 21-4.34-4.34" />
      <circle cx="11" cy="11" r="8" />
    </svg>
  )
}

export default async function NotFound() {
  const { site } = getCatalogSiteData()
  const categories = site.topics.slice(0, 8)
  const country = await readShopperCountry()
  const bestsellers = await fetchBestsellerHits(5, country)

  return (
    <div className={styles.page} data-testid="not-found-page">
      <section className={styles.lead} aria-labelledby="not-found-heading">
        <p className={styles.eyebrow}>Error 404</p>
        <h1 id="not-found-heading" className={styles.heading}>
          We could not find that page
        </h1>
        <p className={styles.copy}>
          The link may be old or the product may no longer be on sale. Search for a gift or pick
          a category below.
        </p>

        <form action="/search" method="get" role="search" className={styles.searchForm}>
          <label htmlFor="not-found-search" className="sr-only">
            Search gifts
          </label>
          <input
            id="not-found-search"
            name="q"
            type="search"
            autoComplete="off"
            placeholder="Search for a gift, name or occasion"
            className={styles.searchInput}
            data-testid="not-found-search"
          />
          <button type="submit" className={styles.searchButton}>
            <SearchIcon />
            <span>Search</span>
          </button>
        </form>

        <div className={styles.actions}>
          <LinkButton href="/" variant="secondary" size="md">
            Go to the home page
          </LinkButton>
          <LinkButton href="/track-order" variant="ghost" size="md">
            Track an order
          </LinkButton>
        </div>
      </section>

      {categories.length > 0 && (
        <nav className={styles.categories} aria-labelledby="not-found-categories">
          <h2 id="not-found-categories" className={styles.subheading}>
            Popular categories
          </h2>
          <ul className={styles.categoryList}>
            {categories.map((cat) => (
              <li key={cat.slug}>
                <a href={cat.href} className={styles.categoryLink}>
                  {cat.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      )}

      <ProductRowSection
        title="Best sellers right now"
        headingId="not-found-bestsellers"
        hits={bestsellers}
        testId="not-found-bestsellers"
      />
    </div>
  )
}
