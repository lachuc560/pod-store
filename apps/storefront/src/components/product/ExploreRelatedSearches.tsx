import { Search } from "lucide-react"
import { StoreImage } from "@/ui/StoreImage"
import styles from "./ProductBelowFold.module.css"
import type { ExploreTile } from "./related-search-tiles"

const PRIMARY_TILE_COUNT = 6

function thumbSrc(image: string): string {
  return /^\/img\/.+\.(?:jpe?g|png|webp)$/i.test(image) && !image.includes("?")
    ? `${image}?w=160`
    : image
}

function TileLink({ tile }: { tile: ExploreTile }) {
  return (
    <a href={tile.href} className={styles.exploreTile} data-testid="explore-tile">
      {tile.image ? (
        <StoreImage
          src={thumbSrc(tile.image)}
          alt=""
          width={72}
          height={72}
          className={styles.exploreThumb}
        />
      ) : (
        <span className={styles.exploreIconThumb} aria-hidden="true">
          <Search size={20} />
        </span>
      )}
      <span className={styles.exploreLabel}>{tile.label}</span>
    </a>
  )
}

/**
 * Pure Server Component (zero client JS) using native <details> for "Show more".
 * Each tile has its own photo or a neutral icon; a photo is never repeated across tiles.
 */
export function ExploreRelatedSearches({ tiles }: { tiles: ExploreTile[] }) {
  if (tiles.length === 0) return null

  const primary = tiles.slice(0, PRIMARY_TILE_COUNT)
  const extra = tiles.slice(PRIMARY_TILE_COUNT)

  return (
    <section
      className={styles.exploreSection}
      aria-labelledby="explore-related-heading"
      data-testid="explore-related-searches"
    >
      <h2 id="explore-related-heading" className={styles.sectionHeading}>
        Explore related searches
      </h2>

      <div className={styles.exploreGrid}>
        {primary.map((tile) => (
          <TileLink key={tile.key} tile={tile} />
        ))}
      </div>

      {extra.length > 0 && (
        <details className={styles.exploreDetails}>
          <summary className={styles.showMoreBtn} data-testid="explore-show-more">
            Show {extra.length} more
          </summary>
          <div className={styles.exploreGrid}>
            {extra.map((tile) => (
              <TileLink key={tile.key} tile={tile} />
            ))}
          </div>
        </details>
      )}
    </section>
  )
}
