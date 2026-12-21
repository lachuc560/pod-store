"use client"

import Link from "next/link"
import { formatPriceUsd } from "@/lib/filters"
import type { MegaMenuGroupData } from "@/lib/mega-menu"
import { StoreImage } from "@/ui/StoreImage"
import styles from "./MegaMenuPanel.module.css"

export interface MegaMenuPanelProps {
  group: MegaMenuGroupData
  onClose: () => void
  onMouseEnter?: () => void
  onMouseLeave?: () => void
}

export function MegaMenuPanel({
  group,
  onClose,
  onMouseEnter,
  onMouseLeave,
}: MegaMenuPanelProps) {
  if (!group.hasPanel) return null

  return (
    <>
      <div
        className={styles.backdrop}
        aria-hidden="true"
        data-testid="mega-menu-overlay"
        onClick={onClose}
      />
      <nav
        id={`mega-${group.slug}`}
        aria-label={`${group.name} menu`}
        className={styles.panel}
        data-testid="mega-menu"
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
      >
        <div className={styles.inner}>
          {/* Columns 1 and 2: Product types (with All <group> first) */}
          <div className={styles.col}>
            <h2 className={styles.colHeading}>Product types</h2>
            <ul className={styles.typesGrid}>
              <li>
                <Link
                  href={group.allHref}
                  className={`${styles.menuLink} ${styles.allLink}`}
                  onClick={onClose}
                >
                  <span>All {group.name}</span>
                  <span className={styles.itemCount} aria-hidden="true">
                    ({group.totalCount})
                  </span>
                </Link>
              </li>
              {group.productTypes.map((item) => (
                <li key={item.type}>
                  <Link href={item.href} className={styles.menuLink} onClick={onClose}>
                    <span>{item.name}</span>
                    <span className={styles.itemCount} aria-hidden="true">
                      ({item.count})
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          {/* Column 3: Secondary facet list (By recipient / By occasion) */}
          <div className={styles.col}>
            <h2 className={styles.colHeading}>{group.secondaryHeading}</h2>
            {group.secondaryItems.length > 0 ? (
              <ul className={styles.singleList}>
                {group.secondaryItems.map((facet) => (
                  <li key={facet.slug}>
                    <Link href={facet.href} className={styles.menuLink} onClick={onClose}>
                      <span>{facet.label}</span>
                      <span className={styles.itemCount} aria-hidden="true">
                        ({facet.count})
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <ul className={styles.singleList}>
                <li>
                  <Link href={group.allHref} className={styles.menuLink} onClick={onClose}>
                    <span>Browse all {group.name.toLowerCase()}</span>
                  </Link>
                </li>
              </ul>
            )}
          </div>

          {/* Column 4: Featured picture tiles (up to 2 published non-demo products) */}
          <div className={styles.col}>
            <h2 className={styles.colHeading}>Featured</h2>
            {group.featured.length > 0 ? (
              <div className={styles.featuredGrid}>
                {group.featured.slice(0, 2).map((tile) => (
                  <Link
                    key={tile.id}
                    href={tile.href}
                    className={styles.featuredCard}
                    onClick={onClose}
                    data-testid="mega-featured-tile"
                  >
                    <div className={styles.featuredMedia}>
                      <StoreImage
                        src={tile.image}
                        alt={tile.label}
                        width={220}
                        height={220}
                        sizes="180px"
                        loading="eager"
                        className={styles.featuredImg}
                      />
                    </div>
                    <span className={styles.featuredLabel}>{tile.label}</span>
                    {tile.price !== null && (
                      <span className={styles.featuredPrice}>{formatPriceUsd(tile.price)}</span>
                    )}
                  </Link>
                ))}
              </div>
            ) : (
              <p className={styles.itemCount}>Explore all {group.name.toLowerCase()}.</p>
            )}
          </div>
        </div>
      </nav>
    </>
  )
}
