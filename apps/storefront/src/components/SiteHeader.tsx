"use client"

import {
  useCallback,
  useEffect,
  useState,
  type ComponentType,
  type ReactNode,
} from "react"
import { usePathname } from "next/navigation"
import { CheckoutHeader, isCheckoutPath } from "@/app/checkout/CheckoutHeader"
import type { MegaMenuGroupData } from "@/lib/mega-menu"
import type { TrendingChip, TrustItem } from "@/lib/site-data"
import { IconButton } from "@/ui/IconButton"
import { useOptionalCart } from "./CartContext"
import { fetchMegaMenuGroupsOnce } from "./menu-client-cache"
import type { MobileMenuDrawerProps } from "./MobileMenuDrawer"
import { SearchBox } from "./SearchBox"
import type { SiteHeaderDesktopNavProps } from "./SiteHeaderDesktopNav"
import { TrustIcon } from "./TrustIcon"
import styles from "./SiteHeader.module.css"

export interface CategoryNavGroupShell {
  name: string
  slug: string
  allHref: string
  hasPanel: boolean
}

export interface SiteHeaderProps {
  storeName: string
  trustItems: TrustItem[]
  categoryGroups: CategoryNavGroupShell[]
  trendingTerms: string[]
  trendingChips: TrendingChip[]
  approvedReviewCount?: number
  currencyCode?: string
  cartCount?: number
  regionSlot?: ReactNode
  signedIn?: boolean
  customerFirstName?: string | null
  initialWishlistIds?: string[] | null
}

const SVG_BASE = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true as const,
}

export function SiteHeader({
  storeName,
  trustItems,
  categoryGroups,
  trendingTerms,
  trendingChips,
  approvedReviewCount = 0,
  currencyCode = "USD",
  cartCount = 0,
  regionSlot = null,
  signedIn = false,
  customerFirstName = null,
  initialWishlistIds = null,
}: SiteHeaderProps) {
  const pathname = usePathname()
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [MobileDrawerComp, setMobileDrawerComp] =
    useState<ComponentType<MobileMenuDrawerProps> | null>(null)
  const [DesktopNavComp, setDesktopNavComp] =
    useState<ComponentType<SiteHeaderDesktopNavProps> | null>(null)
  const [loadedMenuGroups, setLoadedMenuGroups] = useState<MegaMenuGroupData[] | null>(null)
  const [activeTrustIndex, setActiveTrustIndex] = useState(0)
  const [trustPaused, setTrustPaused] = useState(false)
  const [searchFocused, setSearchFocused] = useState(false)
  const [wishlistCount, setWishlistCount] = useState<number>(initialWishlistIds?.length ?? 0)

  const cartCtx = useOptionalCart()
  const displayCartCount = cartCtx?.cart?.count ?? cartCount
  const visibleTrust = trustItems.slice(0, 3)

  useEffect(() => {
    if (typeof window === "undefined") return
    const mq = window.matchMedia("(min-width: 990px)")
    let active = true
    const loadIfDesktop = () => {
      if (!mq.matches) return
      void import("./SiteHeaderDesktopNav").then((m) => {
        if (active) setDesktopNavComp(() => m.SiteHeaderDesktopNav)
      })
    }
    loadIfDesktop()
    mq.addEventListener("change", loadIfDesktop)
    return () => {
      active = false
      mq.removeEventListener("change", loadIfDesktop)
    }
  }, [])

  useEffect(() => {
    const readIds = (): string[] => {
      try {
        const parsed = JSON.parse(window.localStorage.getItem("pod_store_wishlist") || "[]")
        return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []
      } catch {
        return []
      }
    }
    const syncWishlist = () => setWishlistCount(readIds().length)
    if (signedIn && Array.isArray(initialWishlistIds)) {
      const merged = [...new Set([...initialWishlistIds, ...readIds()])]
      try {
        window.localStorage.setItem("pod_store_wishlist", JSON.stringify(merged))
        window.dispatchEvent(new CustomEvent("pod-wishlist-updated"))
      } catch {
        // ignore storage errors
      }
      setWishlistCount(merged.length)
    } else {
      syncWishlist()
    }
    window.addEventListener("pod-wishlist-updated", syncWishlist)
    window.addEventListener("storage", syncWishlist)
    return () => {
      window.removeEventListener("pod-wishlist-updated", syncWishlist)
      window.removeEventListener("storage", syncWishlist)
    }
  }, [signedIn, initialWishlistIds])

  const ensureMenuDataLoaded = useCallback(() => {
    if (loadedMenuGroups) return
    void fetchMegaMenuGroupsOnce().then((groups) => {
      if (groups.length > 0) setLoadedMenuGroups(groups)
    })
  }, [loadedMenuGroups])

  useEffect(() => {
    if (visibleTrust.length <= 1 || trustPaused) return
    if (
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return
    }
    const timer = window.setInterval(() => {
      setActiveTrustIndex((prev) => (prev + 1) % visibleTrust.length)
    }, 5000)
    return () => window.clearInterval(timer)
  }, [visibleTrust.length, trustPaused])

  useEffect(() => {
    if (!drawerOpen) return
    ensureMenuDataLoaded()
    if (MobileDrawerComp) return
    let active = true
    void import("./MobileMenuDrawer").then((m) => {
      if (active) setMobileDrawerComp(() => m.MobileMenuDrawer)
    })
    return () => {
      active = false
    }
  }, [drawerOpen, MobileDrawerComp, ensureMenuDataLoaded])

  // Checkout gets a stripped header (logo, security note, help); hooks above still run.
  if (isCheckoutPath(pathname)) return <CheckoutHeader storeName={storeName} />

  return (
    <header className={styles.header} data-testid="site-header">
      <div
        className={styles.trustStrip}
        data-testid="trust-strip"
        onMouseEnter={() => setTrustPaused(true)}
        onMouseLeave={() => setTrustPaused(false)}
        onFocusCapture={() => setTrustPaused(true)}
        onBlurCapture={() => setTrustPaused(false)}
      >
        <div className={styles.trustInner}>
          <ul className={styles.trustList}>
            {visibleTrust.map((item, idx) => (
              <li
                key={`${item.lead}-${idx}`}
                className={[
                  styles.trustItem,
                  idx === activeTrustIndex ? styles.trustItemActive : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
              >
                <TrustIcon icon={item.icon} size={14} className={styles.trustIcon} />
                <span className={styles.trustText}>
                  <strong className={styles.trustLead}>{item.lead}</strong>
                  {item.detail ? <span className={styles.trustDetail}> {item.detail}</span> : null}
                </span>
              </li>
            ))}
          </ul>
          <div className={styles.trustSrAll} data-testid="trust-sr-all">
            {visibleTrust.map((item, idx) => (
              <p key={`sr-${idx}`}>
                {item.lead}
                {item.detail ? ` ${item.detail}` : ""}
              </p>
            ))}
          </div>
          {regionSlot ?? (
            <span className={styles.currencyTag} data-testid="region-display-strip">
              United States ({currencyCode.toUpperCase()})
            </span>
          )}
        </div>
      </div>

      <div className={styles.mainBar}>
        <div className={styles.menuTrigger}>
          <IconButton
            label="Open categories menu"
            variant="ghost"
            size="md"
            onClick={() => setDrawerOpen(true)}
            data-testid="menu-open"
          >
            <svg width={22} height={22} {...SVG_BASE}>
              <line x1="4" x2="20" y1="12" y2="12" />
              <line x1="4" x2="20" y1="6" y2="6" />
              <line x1="4" x2="20" y1="18" y2="18" />
            </svg>
          </IconButton>
        </div>

        <a href="/" className={styles.logo}>
          <span>{storeName}</span>
          <span className={styles.logoAccent} aria-hidden="true">
            .
          </span>
        </a>

        <div
          className={styles.searchArea}
          onFocusCapture={() => setSearchFocused(true)}
          onBlurCapture={(e) => {
            const next = e.relatedTarget as Node | null
            if (next && e.currentTarget.contains(next)) return
            setSearchFocused(false)
          }}
        >
          <SearchBox trendingTerms={trendingTerms} />
          {trendingChips.length > 0 && (
            <div
              className={[
                styles.trendingBar,
                searchFocused ? styles.trendingBarVisible : "",
              ]
                .filter(Boolean)
                .join(" ")}
              data-testid="trending-chips"
            >
              <span className={styles.trendingLabel}>Trending:</span>
              <div className={styles.trendingScroll}>
                {trendingChips.map((chip) => (
                  <a
                    key={`${chip.label}-${chip.href}`}
                    href={chip.href}
                    className={styles.trendingChip}
                  >
                    {chip.label}
                  </a>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className={styles.actions}>
          <a
            href="/track-order"
            className={styles.actionBtn}
            data-testid="header-track-order"
          >
            <span className={styles.actionIconWrap}>
              <svg width={20} height={20} {...SVG_BASE}>
                <path d="M21 10V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l2-1.14" />
                <path d="m7.5 4.27 9 5.15" />
                <polyline points="3.29 7 12 12 20.71 7" />
                <line x1="12" y1="22" x2="12" y2="12" />
                <circle cx="18.5" cy="15.5" r="2.5" />
                <path d="M20.27 17.27 22 19" />
              </svg>
            </span>
            <span className={styles.actionLabel}>Track order</span>
          </a>

          <a
            href="/wishlist"
            className={`${styles.actionBtn} ${styles.wishlistActionBtn}`}
            data-testid="header-wishlist"
          >
            <span className={styles.actionIconWrap}>
              <svg width={20} height={20} {...SVG_BASE}>
                <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
              </svg>
              <span
                className={styles.cartBadge}
                aria-hidden="true"
                data-testid="header-wishlist-count"
              >
                {wishlistCount}
              </span>
            </span>
            <span className={styles.actionLabel}>Saved</span>
            <span className="sr-only">
              {" "}
              ({wishlistCount} {wishlistCount === 1 ? "item" : "items"})
            </span>
          </a>

          <a href="/account" className={styles.actionBtn} data-testid="header-account">
            <span className={styles.actionIconWrap}>
              <svg width={20} height={20} {...SVG_BASE}>
                <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
                <circle cx="12" cy="7" r="4" />
              </svg>
            </span>
            <span className={styles.actionLabel}>
              {signedIn && customerFirstName ? customerFirstName : "Account"}
            </span>
          </a>

          {(() => {
            const cartInner = (
              <>
                <span className={styles.actionIconWrap}>
                  <svg width={20} height={20} {...SVG_BASE}>
                    <path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z" />
                    <path d="M3 6h18" />
                    <path d="M16 10a4 4 0 0 1-8 0" />
                  </svg>
                  <span className={styles.cartBadge} aria-hidden="true" data-testid="header-cart-count">
                    {displayCartCount}
                  </span>
                </span>
                <span className={styles.actionLabel}>Cart</span>
                <span className="sr-only">
                  {" "}
                  ({displayCartCount} {displayCartCount === 1 ? "item" : "items"})
                </span>
              </>
            )
            return cartCtx ? (
              <button
                type="button"
                className={styles.actionBtn}
                onClick={cartCtx.openDrawer}
                data-testid="header-cart-btn"
              >
                {cartInner}
              </button>
            ) : (
              <a href="/cart" className={styles.actionBtn} data-testid="header-cart-btn">
                {cartInner}
              </a>
            )
          })()}
        </div>
      </div>

      {DesktopNavComp ? (
        <DesktopNavComp
          categoryGroups={categoryGroups}
          approvedReviewCount={approvedReviewCount}
          loadedMenuGroups={loadedMenuGroups}
          ensureMenuDataLoaded={ensureMenuDataLoaded}
        />
      ) : (
        <div className={styles.categoryBar}>
          <div className={styles.categoryInner}>
            <nav aria-label="Product categories" className={styles.categoryLeft}>
              {categoryGroups.map((group) => (
                <a key={group.slug} href={group.allHref} className={styles.catTrigger}>
                  <span>{group.name}</span>
                </a>
              ))}
              <a href="/explore/christmas" className={styles.catTrigger}>
                Holiday gifts
              </a>
              <a href="/explore/mom" className={styles.catTrigger}>
                Gifts for Mom
              </a>
              <a href="/search?sort=newest" className={styles.catTrigger}>
                New this week
              </a>
            </nav>
            <div className={styles.categoryRight}>
              {approvedReviewCount >= 3 && (
                <a href="/reviews" className={styles.reviewsNavLink} data-testid="header-reviews-link">
                  <span>Reviews</span>
                </a>
              )}
              <a href="/create" className={styles.createPill} data-testid="header-create-btn">
                <span>Create your own</span>
              </a>
            </div>
          </div>
        </div>
      )}

      {drawerOpen && MobileDrawerComp && loadedMenuGroups && (
        <MobileDrawerComp
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          groups={loadedMenuGroups}
          approvedReviewCount={approvedReviewCount}
        />
      )}
    </header>
  )
}
