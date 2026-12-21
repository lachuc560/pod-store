"use client"

import Link from "next/link"
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type FocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react"
import type { MegaMenuGroupData } from "@/lib/mega-menu"
import type { MegaMenuPanelProps } from "./MegaMenuPanel"
import { FOCUSABLE_SELECTOR, megaPanelKeyAction, megaTriggerKeyAction } from "./nav-a11y"
import type { CategoryNavGroupShell } from "./SiteHeader"
import styles from "./SiteHeader.module.css"

const HOVER_INTENT_MS = 150
const CLOSE_GRACE_MS = 180

const SVG_BASE = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true as const,
}

export interface SiteHeaderDesktopNavProps {
  categoryGroups: CategoryNavGroupShell[]
  approvedReviewCount: number
  loadedMenuGroups: MegaMenuGroupData[] | null
  ensureMenuDataLoaded: () => void
}

export function SiteHeaderDesktopNav({
  categoryGroups,
  approvedReviewCount,
  loadedMenuGroups,
  ensureMenuDataLoaded,
}: SiteHeaderDesktopNavProps) {
  const [MegaPanelComp, setMegaPanelComp] = useState<ComponentType<MegaMenuPanelProps> | null>(null)
  const [openGroupSlug, setOpenGroupSlug] = useState<string | null>(null)
  const [pinnedGroupSlug, setPinnedGroupSlug] = useState<string | null>(null)

  const navRef = useRef<HTMLDivElement>(null)
  const topNavItemRefs = useRef<Array<HTMLElement | null>>([])
  const triggerRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const hoverTimerRef = useRef<number | null>(null)
  const closeTimerRef = useRef<number | null>(null)
  const panelHostRef = useRef<HTMLDivElement>(null)
  const pendingFocusFirstRef = useRef(false)

  const clearTimers = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = null
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }, [])

  const closeMegaMenu = useCallback(
    (restoreFocus = false) => {
      clearTimers()
      const prevSlug = openGroupSlug
      setOpenGroupSlug(null)
      setPinnedGroupSlug(null)
      if (restoreFocus && prevSlug) {
        triggerRefs.current[prevSlug]?.focus()
      }
    },
    [clearTimers, openGroupSlug]
  )

  const ensureMegaPanelLoaded = useCallback(() => {
    ensureMenuDataLoaded()
    if (MegaPanelComp) return
    void import("./MegaMenuPanel").then((m) => {
      setMegaPanelComp(() => m.MegaMenuPanel)
    })
  }, [MegaPanelComp, ensureMenuDataLoaded])

  useEffect(() => () => clearTimers(), [clearTimers])

  useEffect(() => {
    if (!openGroupSlug) return
    function onDocMouseDown(e: MouseEvent) {
      if (navRef.current && !navRef.current.contains(e.target as Node)) {
        closeMegaMenu(false)
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault()
        closeMegaMenu(true)
      }
    }
    document.addEventListener("mousedown", onDocMouseDown)
    document.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("mousedown", onDocMouseDown)
      document.removeEventListener("keydown", onKeyDown)
    }
  }, [openGroupSlug, closeMegaMenu])

  const activeGroup =
    loadedMenuGroups?.find((g) => g.slug === openGroupSlug && g.hasPanel) || null
  const panelRendered = Boolean(activeGroup && MegaPanelComp)

  function panelLinks(): HTMLElement[] {
    const host = panelHostRef.current
    if (!host) return []
    return Array.from(host.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
  }

  function focusFirstPanelLink(): boolean {
    const first = panelLinks()[0]
    if (!first) return false
    first.focus()
    return true
  }

  // ArrowDown on a closed trigger opens the panel; the panel and its data may still be loading,
  // so focus moves to the first link once it has rendered.
  useEffect(() => {
    if (!panelRendered || !pendingFocusFirstRef.current) return
    pendingFocusFirstRef.current = false
    panelHostRef.current?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR)?.focus()
  }, [panelRendered, openGroupSlug])

  function handlePanelKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    const links = panelLinks()
    const index = links.indexOf(document.activeElement as HTMLElement)
    const action = megaPanelKeyAction(e.key, e.shiftKey, index, links.length)
    if (action.kind === "none") return
    if (action.kind === "focus-index") {
      e.preventDefault()
      links[action.index]?.focus()
      return
    }
    const trigger = openGroupSlug ? triggerRefs.current[openGroupSlug] : null
    if (!trigger) return
    if (action.kind === "back-to-trigger") {
      e.preventDefault()
      trigger.focus()
      return
    }
    // leave-forward: continue with whatever follows the trigger in the bar, then close.
    const host = panelHostRef.current
    const barItems = Array.from(
      navRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR) ?? []
    ).filter((el) => !host?.contains(el))
    const next = barItems[barItems.indexOf(trigger) + 1]
    // With nothing after the trigger, the browser's Tab leaves the bar and the blur handler closes.
    if (!next) return
    e.preventDefault()
    next.focus()
    closeMegaMenu(false)
  }

  function handleTriggerMouseEnter(group: CategoryNavGroupShell) {
    if (!group.hasPanel) return
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
    ensureMegaPanelLoaded()
    if (pinnedGroupSlug || openGroupSlug === group.slug) return
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current)
    }
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null
      setOpenGroupSlug(group.slug)
    }, HOVER_INTENT_MS)
  }

  function handleNavMouseLeave() {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = null
    }
    if (pinnedGroupSlug || !openGroupSlug) return
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null
      setOpenGroupSlug(null)
    }, CLOSE_GRACE_MS)
  }

  function handlePanelMouseEnter() {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }

  function handleNavBlur(e: FocusEvent<HTMLDivElement>) {
    if (!openGroupSlug) return
    const nextTarget = e.relatedTarget as Node | null
    if (nextTarget && navRef.current?.contains(nextTarget)) return
    closeMegaMenu(false)
  }

  function handleTopItemKeyDown(
    e: ReactKeyboardEvent<HTMLElement>,
    index: number,
    group?: CategoryNavGroupShell
  ) {
    const items = topNavItemRefs.current.filter((el): el is HTMLElement => Boolean(el))
    if (items.length === 0) return

    if (e.key === "ArrowRight") {
      e.preventDefault()
      items[(index + 1) % items.length]?.focus()
      return
    }
    if (e.key === "ArrowLeft") {
      e.preventDefault()
      items[(index - 1 + items.length) % items.length]?.focus()
      return
    }
    if (e.key === "Home") {
      e.preventDefault()
      items[0]?.focus()
      return
    }
    if (e.key === "End") {
      e.preventDefault()
      items[items.length - 1]?.focus()
      return
    }
    if (!group) return
    const isOpen = openGroupSlug === group.slug
    const action = megaTriggerKeyAction(e.key, e.shiftKey, isOpen, group.hasPanel)
    if (action.kind === "open-and-focus-first") {
      e.preventDefault()
      ensureMegaPanelLoaded()
      clearTimers()
      pendingFocusFirstRef.current = true
      setPinnedGroupSlug(group.slug)
      setOpenGroupSlug(group.slug)
      return
    }
    if (action.kind === "focus-first") {
      // Tab or ArrowDown on an open trigger goes into its panel, not to the next top item.
      if (focusFirstPanelLink()) {
        e.preventDefault()
        setPinnedGroupSlug(group.slug)
      } else if (e.key === "ArrowDown") {
        e.preventDefault()
        pendingFocusFirstRef.current = true
        ensureMegaPanelLoaded()
      }
    }
  }

  let cursor = 0

  return (
    <div
      ref={navRef}
      className={styles.categoryBar}
      onMouseLeave={handleNavMouseLeave}
      onBlur={handleNavBlur}
    >
      <div className={styles.categoryInner}>
        <nav aria-label="Product categories" className={styles.categoryLeft}>
          {categoryGroups.map((group) => {
            const idx = cursor++
            if (!group.hasPanel) {
              return (
                <Link
                  key={group.slug}
                  href={group.allHref}
                  prefetch={false}
                  className={styles.catTrigger}
                  ref={(el) => {
                    topNavItemRefs.current[idx] = el
                  }}
                  onKeyDown={(e) => handleTopItemKeyDown(e, idx)}
                >
                  <span>{group.name}</span>
                </Link>
              )
            }

            const isOpen = openGroupSlug === group.slug
            return (
              <button
                key={group.slug}
                ref={(el) => {
                  topNavItemRefs.current[idx] = el
                  triggerRefs.current[group.slug] = el
                }}
                type="button"
                className={[styles.catTrigger, isOpen ? styles.catTriggerActive : ""]
                  .filter(Boolean)
                  .join(" ")}
                aria-expanded={isOpen}
                aria-controls={`mega-${group.slug}`}
                onMouseEnter={() => handleTriggerMouseEnter(group)}
                onFocus={ensureMegaPanelLoaded}
                onKeyDown={(e) => handleTopItemKeyDown(e, idx, group)}
                onClick={() => {
                  ensureMegaPanelLoaded()
                  clearTimers()
                  if (pinnedGroupSlug === group.slug) {
                    closeMegaMenu(false)
                  } else {
                    setPinnedGroupSlug(group.slug)
                    setOpenGroupSlug(group.slug)
                  }
                }}
              >
                <span>{group.name}</span>
                <svg
                  width={16}
                  height={16}
                  {...SVG_BASE}
                  className={[styles.catChevron, isOpen ? styles.catChevronOpen : ""]
                    .filter(Boolean)
                    .join(" ")}
                >
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>
            )
          })}

          {(() => {
            const holidayIdx = cursor++
            const momIdx = cursor++
            const newestIdx = cursor++
            return (
              <>
                <Link
                  href="/explore/christmas"
                  prefetch={false}
                  className={styles.catTrigger}
                  ref={(el) => {
                    topNavItemRefs.current[holidayIdx] = el
                  }}
                  onMouseEnter={() => {
                    if (!pinnedGroupSlug) closeMegaMenu(false)
                  }}
                  onKeyDown={(e) => handleTopItemKeyDown(e, holidayIdx)}
                >
                  Holiday gifts
                </Link>
                <Link
                  href="/explore/mom"
                  prefetch={false}
                  className={styles.catTrigger}
                  ref={(el) => {
                    topNavItemRefs.current[momIdx] = el
                  }}
                  onMouseEnter={() => {
                    if (!pinnedGroupSlug) closeMegaMenu(false)
                  }}
                  onKeyDown={(e) => handleTopItemKeyDown(e, momIdx)}
                >
                  Gifts for Mom
                </Link>
                <Link
                  href="/search?sort=newest"
                  prefetch={false}
                  className={styles.catTrigger}
                  ref={(el) => {
                    topNavItemRefs.current[newestIdx] = el
                  }}
                  onMouseEnter={() => {
                    if (!pinnedGroupSlug) closeMegaMenu(false)
                  }}
                  onKeyDown={(e) => handleTopItemKeyDown(e, newestIdx)}
                >
                  New this week
                </Link>
              </>
            )
          })()}
        </nav>

        <div className={styles.categoryRight}>
          {approvedReviewCount >= 3 && (
            <Link
              href="/reviews"
              prefetch={false}
              className={styles.reviewsNavLink}
              data-testid="header-reviews-link"
            >
              <svg
                width={15}
                height={15}
                viewBox="0 0 24 24"
                fill="currentColor"
                stroke="currentColor"
                strokeWidth={1.5}
                strokeLinejoin="round"
                className={styles.reviewsStar}
                aria-hidden="true"
              >
                <path d="M12 2.4l2.92 5.92 6.53.95-4.72 4.6 1.11 6.51L12 17.3l-5.84 3.08 1.11-6.51-4.72-4.6 6.53-.95L12 2.4z" />
              </svg>
              <span>Reviews</span>
            </Link>
          )}
          <Link href="/create" prefetch={false} className={styles.createPill} data-testid="header-create-btn">
            <svg width={15} height={15} {...SVG_BASE}>
              <circle cx="13.5" cy="6.5" r=".5" fill="currentColor" />
              <circle cx="17.5" cy="10.5" r=".5" fill="currentColor" />
              <circle cx="8.5" cy="7.5" r=".5" fill="currentColor" />
              <circle cx="6.5" cy="12.5" r=".5" fill="currentColor" />
              <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z" />
            </svg>
            <span>Create your own</span>
          </Link>
        </div>
      </div>

      {activeGroup && MegaPanelComp && (
        <div ref={panelHostRef} className={styles.megaPanelHost} onKeyDown={handlePanelKeyDown}>
          <MegaPanelComp
            group={activeGroup}
            onClose={() => closeMegaMenu(false)}
            onMouseEnter={handlePanelMouseEnter}
            onMouseLeave={handleNavMouseLeave}
          />
        </div>
      )}
    </div>
  )
}
