"use client"

import { Heart } from "lucide-react"
import Link from "next/link"
import { type ReactNode, useCallback, useEffect, useState } from "react"
import { productHref } from "@/lib/filters"
import type { SearchProductHit } from "@/lib/search"
import {
  mergeWishlistIds,
  readLocalWishlistIds,
  WISHLIST_SYNC_EVENT,
  writeLocalWishlistIds,
} from "@/lib/wishlist"
import { LinkButton } from "@/ui/Button"
import { EmptyState } from "@/ui/EmptyState"
import { ErrorState } from "@/ui/ErrorState"
import { ProductCard } from "@/ui/ProductCard"
import { Skeleton } from "@/ui/Skeleton"
import styles from "./wishlist.module.css"

export function WishlistClient({
  signedIn,
  initialAccountWishlistIds,
  personalisedTypes,
  freeShippingThreshold,
  bestsellerRow = null,
}: {
  signedIn: boolean
  initialAccountWishlistIds: string[]
  personalisedTypes: Record<string, boolean>
  freeShippingThreshold: number | null
  /** Server-rendered best-seller row shown under the empty state. */
  bestsellerRow?: ReactNode
}) {
  const [savedIds, setSavedIds] = useState<string[]>([])
  const [products, setProducts] = useState<SearchProductHit[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const loadProductsForIds = useCallback(async (ids: string[]) => {
    if (ids.length === 0) {
      setProducts([])
      setLoading(false)
      setError(null)
      return
    }
    setLoading(true)
    setError(null)
    try {
      // Batch in chunks of 20 (matches backend MAX_FACET_VALUES for ids)
      const chunks: string[][] = []
      for (let i = 0; i < ids.length; i += 20) {
        chunks.push(ids.slice(i, i + 20))
      }
      const hits: SearchProductHit[] = []
      for (const chunk of chunks) {
        const res = await fetch(
          `/api/search?ids=${encodeURIComponent(chunk.join(","))}&limit=${chunk.length}`,
          { cache: "no-store" }
        )
        if (!res.ok) {
          throw new Error(`Search service responded with HTTP ${res.status}`)
        }
        const data = (await res.json()) as { hits?: SearchProductHit[] }
        if (Array.isArray(data.hits)) hits.push(...data.hits)
      }
      const byId = new Map(hits.map((h) => [h.id, h]))
      const ordered = ids
        .map((id) => byId.get(id))
        .filter((h): h is SearchProductHit => Boolean(h))
      setProducts(ordered)
    } catch {
      setError("We could not load your saved items right now. Try refreshing the page.")
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    const localIds = readLocalWishlistIds()
    let initial = localIds
    if (signedIn) {
      const merged = mergeWishlistIds(initialAccountWishlistIds, localIds)
      initial = merged
      writeLocalWishlistIds(merged)
      const needsSync =
        merged.length !== initialAccountWishlistIds.length ||
        merged.some((id, idx) => initialAccountWishlistIds[idx] !== id)
      if (needsSync) {
        void fetch("/api/account/wishlist", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: "merge", ids: merged }),
        }).catch(() => undefined)
      }
    }
    setSavedIds(initial)
    void loadProductsForIds(initial)
  }, [signedIn, initialAccountWishlistIds, loadProductsForIds])

  useEffect(() => {
    const onSync = () => {
      const next = readLocalWishlistIds()
      setSavedIds(next)
      setProducts((prev) => {
        const nextSet = new Set(next)
        const kept = prev.filter((p) => nextSet.has(p.id))
        if (kept.length !== next.length) {
          void loadProductsForIds(next)
        }
        return kept
      })
    }
    window.addEventListener(WISHLIST_SYNC_EVENT, onSync)
    window.addEventListener("storage", onSync)
    return () => {
      window.removeEventListener(WISHLIST_SYNC_EVENT, onSync)
      window.removeEventListener("storage", onSync)
    }
  }, [loadProductsForIds])

  const hasRatings = products.some(
    (p) => (p.rating_count ?? p.review_count ?? 0) > 0 && (p.rating_avg ?? p.rating ?? 0) > 0
  )

  return (
    <div className={styles.page} data-testid="wishlist-page">
      <header className={styles.header}>
        <h1 className={styles.heading}>Saved items</h1>
        <p className={styles.subtitle} data-testid="wishlist-count-summary">
          {savedIds.length === 0
            ? "Keep gift ideas in one place while you compare styles and options."
            : `${savedIds.length} ${savedIds.length === 1 ? "saved item" : "saved items"}`}
        </p>
      </header>

      {!signedIn && (
        <div className={styles.syncNotice} data-testid="wishlist-guest-notice">
          <span>Saved items are stored in this browser. Sign in to sync them to your account.</span>
          <Link href="/account/login" className={styles.syncLink}>
            Sign in to sync
          </Link>
        </div>
      )}

      {error ? (
        <ErrorState title="Could not load saved items" description={error} />
      ) : loading ? (
        <div className={styles.grid} aria-busy="true" aria-label="Loading saved items">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} variant="card" />
          ))}
        </div>
      ) : products.length === 0 ? (
        <div className={styles.emptyStack}>
          <EmptyState
            icon={<Heart size={36} aria-hidden="true" />}
            title="No saved items yet"
            description="Tap the heart on any ornament, mug, plaque, or shirt to save it here for later."
          >
            <LinkButton href="/shop/personalized-gifts" variant="primary" size="lg">
              Browse personalized gifts
            </LinkButton>
          </EmptyState>
          {bestsellerRow}
        </div>
      ) : (
        <div className={styles.grid} data-testid="wishlist-grid">
          {products.map((product) => {
            const personalised =
              product.is_personalised ?? Boolean(personalisedTypes[product.product_type])
            const href = productHref(product)
            return (
              <div key={product.id} className={styles.cardWrap}>
                <ProductCard
                  product={product}
                  reserveRatingSlot={hasRatings}
                  freeShippingThreshold={freeShippingThreshold}
                  isPersonalised={personalised}
                />
                <a
                  href={personalised ? `${href}#personalise` : href}
                  className={styles.cardAction}
                  aria-label={`${personalised ? "Personalize" : "View"} ${product.title}`}
                  data-testid="wishlist-card-action"
                >
                  {personalised ? "Personalize" : "View"}
                </a>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
