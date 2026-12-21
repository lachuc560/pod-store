import { formatShipFrom } from "@/lib/filters"
import styles from "./ProductBelowFold.module.css"

export interface ProductFeaturesAndShareProps {
  categoryLinks: Array<{ label: string; href: string }>
  sku: string | null
  themes: Array<{ slug: string; label: string }>
  material: string
  shipFromCountries: string[]
}

/** Features table for the Product details disclosure. Share controls live by the buy button (ShareMenu). */
export function ProductFeaturesAndShare({
  categoryLinks,
  sku,
  themes,
  material,
  shipFromCountries,
}: ProductFeaturesAndShareProps) {
  const shipsFromLabel =
    shipFromCountries.length > 0
      ? shipFromCountries.map((c) => formatShipFrom(c).replace(/^Ships from\s+/i, "")).join(", ")
      : "Confirmed at checkout"

  return (
    <section
      className={styles.featuresSection}
      aria-labelledby="product-features-heading"
      data-testid="product-features"
    >
      <div className={styles.featuresHeader}>
        <h2 id="product-features-heading" className={styles.sectionHeading}>
          Features
        </h2>
      </div>

      <table className={styles.featuresTable}>
        <tbody>
          {categoryLinks.length > 0 && (
            <tr>
              <th scope="row">Category</th>
              <td>
                <span className={styles.catPath}>
                  {categoryLinks.map((c, idx) => (
                    <span key={c.href} className={styles.catCrumb}>
                      {idx > 0 && <span aria-hidden="true">/</span>}
                      <a href={c.href} className={styles.tableLink}>
                        {c.label}
                      </a>
                    </span>
                  ))}
                </span>
              </td>
            </tr>
          )}
          <tr>
            <th scope="row">SKU</th>
            <td>
              <span data-testid="feature-sku">{sku || "Shown per option"}</span>
            </td>
          </tr>
          {themes.length > 0 && (
            <tr>
              <th scope="row">Themes</th>
              <td>
                <span className={styles.themeLinks}>
                  {themes.map((t, idx) => (
                    <span key={t.slug}>
                      {idx > 0 && ", "}
                      <a href={`/explore/${encodeURIComponent(t.slug)}`} className={styles.tableLink}>
                        {t.label}
                      </a>
                    </span>
                  ))}
                </span>
              </td>
            </tr>
          )}
          <tr>
            <th scope="row">Material</th>
            <td>{material}</td>
          </tr>
          <tr>
            <th scope="row">Ships from</th>
            <td>{shipsFromLabel}</td>
          </tr>
        </tbody>
      </table>

      {themes.length > 0 && (
        <div className={styles.relatedTagsRow} aria-label="Related tags" data-testid="related-tags">
          {themes.map((t) => (
            <a
              key={t.slug}
              href={`/explore/${encodeURIComponent(t.slug)}`}
              className={styles.tagChip}
            >
              {t.label}
            </a>
          ))}
        </div>
      )}
    </section>
  )
}
