"use client"

import { ChevronDown, PackageSearch, Palette, Star } from "lucide-react"
import Link from "next/link"
import { useLayoutEffect, useRef, useState } from "react"
import type { MegaMenuGroupData } from "@/lib/mega-menu"
import { Drawer } from "@/ui/Drawer"
import { StoreImage } from "@/ui/StoreImage"
import styles from "./MobileMenuDrawer.module.css"
import { FOCUSABLE_SELECTOR, focusTrapTarget, inertOutside } from "./nav-a11y"

export interface MobileMenuDrawerProps {
  open: boolean
  onClose: () => void
  groups: MegaMenuGroupData[]
  approvedReviewCount?: number
}

export function MobileMenuDrawer({
  open,
  onClose,
  groups,
  approvedReviewCount = 0,
}: MobileMenuDrawerProps) {
  const firstOpenable = groups.find((g) => g.hasPanel)?.slug ?? null
  const [expandedSlug, setExpandedSlug] = useState<string | null>(firstOpenable)
  const contentRef = useRef<HTMLDivElement>(null)

  // aria-modal alone does not stop Tab: trap focus inside the dialog and make the rest of the
  // page inert while it is open. A layout effect so the inert attributes are removed before the
  // Drawer's own cleanup returns focus to the menu button (inert elements cannot take focus).
  useLayoutEffect(() => {
    if (!open) return
    const dialog = contentRef.current?.closest<HTMLElement>('[role="dialog"]')
    if (!dialog) return
    const keep = dialog.parentElement ?? dialog
    const restoreInert = inertOutside(keep, document.documentElement)

    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Tab" || !dialog) return
      const focusables = Array.from(
        dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
      ).filter((el) => el.getClientRects().length > 0)
      const active = document.activeElement as HTMLElement | null
      const target = focusTrapTarget(
        focusables.length,
        active ? focusables.indexOf(active) : -1,
        e.shiftKey
      )
      if (target === null) return
      e.preventDefault()
      focusables[target]?.focus()
    }
    document.addEventListener("keydown", onKeyDown, true)

    return () => {
      document.removeEventListener("keydown", onKeyDown, true)
      restoreInert()
    }
  }, [open])

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Shop categories"
      side="left"
      testId="mobile-menu-drawer"
      footer={
        <div className={styles.pinnedActions} data-testid="drawer-pinned-actions">
          <Link
            href="/track-order"
            className={styles.pinnedSecondary}
            onClick={onClose}
            data-testid="drawer-track-order"
          >
            <PackageSearch size={16} aria-hidden="true" />
            <span>Track order</span>
          </Link>
          <Link
            href="/create"
            className={styles.pinnedAccent}
            onClick={onClose}
            data-testid="drawer-create-own"
          >
            <Palette size={16} aria-hidden="true" />
            <span>Create your own</span>
          </Link>
        </div>
      }
    >
      <div ref={contentRef} className={styles.accordionList}>
        {groups.map((group) => {
          if (!group.hasPanel) {
            return (
              <div key={group.slug} className={styles.accordionItem}>
                <Link href={group.allHref} className={styles.drawerLink} onClick={onClose}>
                  <span>{group.name}</span>
                </Link>
              </div>
            )
          }
          const isOpen = expandedSlug === group.slug
          const panelId = `drawer-panel-${group.slug}`
          return (
            <div key={group.slug} className={styles.accordionItem}>
              <button
                type="button"
                className={[styles.accordionTrigger, isOpen ? styles.accordionTriggerOpen : ""]
                  .filter(Boolean)
                  .join(" ")}
                aria-expanded={isOpen}
                aria-controls={panelId}
                onClick={() => setExpandedSlug(isOpen ? null : group.slug)}
                data-testid={`drawer-accordion-${group.slug}`}
              >
                <span>{group.name}</span>
                <ChevronDown
                  size={18}
                  aria-hidden="true"
                  className={[styles.chevron, isOpen ? styles.chevronOpen : ""]
                    .filter(Boolean)
                    .join(" ")}
                />
              </button>

              {isOpen && (
                <div id={panelId} className={styles.accordionPanel}>
                  {group.featured.length > 0 && (
                    <div className={styles.featuredRow} data-testid="drawer-featured-tiles">
                      {group.featured.slice(0, 2).map((tile) => (
                        <Link
                          key={tile.id}
                          href={tile.href}
                          className={styles.featuredTile}
                          onClick={onClose}
                        >
                          <div className={styles.featuredMedia}>
                            <StoreImage
                              src={tile.image}
                              alt={tile.label}
                              width={160}
                              height={160}
                              sizes="140px"
                              className={styles.featuredImg}
                            />
                          </div>
                          <span className={styles.featuredLabel}>{tile.label}</span>
                        </Link>
                      ))}
                    </div>
                  )}

                  <div>
                    <p className={styles.subHeading}>Product types</p>
                    <ul className={styles.linkList}>
                      <li>
                        <Link
                          href={group.allHref}
                          className={`${styles.drawerLink} ${styles.allLink}`}
                          onClick={onClose}
                        >
                          <span>All {group.name}</span>
                          <span className={styles.countMuted} aria-hidden="true">
                            ({group.totalCount})
                          </span>
                        </Link>
                      </li>
                      {group.productTypes.map((item) => (
                        <li key={item.type}>
                          <Link href={item.href} className={styles.drawerLink} onClick={onClose}>
                            <span>{item.name}</span>
                            <span className={styles.countMuted} aria-hidden="true">
                              ({item.count})
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </div>

                  {group.secondaryItems.length > 0 && (
                    <div>
                      <p className={styles.subHeading}>{group.secondaryHeading}</p>
                      <ul className={styles.linkList}>
                        {group.secondaryItems.map((facet) => (
                          <li key={facet.slug}>
                            <Link href={facet.href} className={styles.drawerLink} onClick={onClose}>
                              <span>{facet.label}</span>
                              <span className={styles.countMuted} aria-hidden="true">
                                ({facet.count})
                              </span>
                            </Link>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>

      <div className={styles.extrasSection}>
        <p className={styles.subHeading}>Quick links</p>
        <ul className={styles.linkList}>
          <li>
            <Link href="/explore/christmas" className={styles.drawerLink} onClick={onClose}>
              Holiday gifts
            </Link>
          </li>
          <li>
            <Link href="/explore/mom" className={styles.drawerLink} onClick={onClose}>
              Gifts for Mom
            </Link>
          </li>
          <li>
            <Link href="/search?sort=newest" className={styles.drawerLink} onClick={onClose}>
              New this week
            </Link>
          </li>
          <li>
            <Link href="/guides" className={styles.drawerLink} onClick={onClose}>
              Gift guides
            </Link>
          </li>
          <li>
            <Link href="/wishlist" className={styles.drawerLink} onClick={onClose}>
              Saved items
            </Link>
          </li>
          <li>
            <Link href="/account" className={styles.drawerLink} onClick={onClose}>
              Account
            </Link>
          </li>
          {approvedReviewCount >= 3 && (
            <li>
              <Link href="/#home-reviews-heading" className={styles.reviewsLink} onClick={onClose}>
                <Star size={16} fill="currentColor" className={styles.starIcon} aria-hidden="true" />
                <span>Reviews</span>
              </Link>
            </li>
          )}
        </ul>
      </div>
    </Drawer>
  )
}
