"use client"

import { HelpCircle, RotateCcw, ShoppingBag, Truck } from "lucide-react"
import Link from "next/link"
import { type ReactNode, useEffect } from "react"
import { useCart } from "@/components/CartContext"
import { CartLineItem } from "@/components/CartLineItem"
import { CartSummary } from "@/components/CartSummary"
import { TrustIcon } from "@/components/TrustIcon"
import type { EnrichedCart } from "@/lib/cart-server"
import type { TrustIconName } from "@/lib/site-data"
import { Button, EmptyState, ErrorState, LinkButton } from "@/ui"
import styles from "./page.module.css"

export interface CartTrustItem {
  icon: TrustIconName
  lead: string
  detail: string
}

export function CartPageClient({
  initialCart,
  initialError = null,
  arrivalLabels = {},
  trustItems = [],
  giftRow = null,
}: {
  initialCart: EnrichedCart | null
  initialError?: string | null
  /** "Arrives Dec 11 to Dec 18 with standard shipping" by product id. */
  arrivalLabels?: Record<string, string>
  trustItems?: CartTrustItem[]
  /** Server-rendered "Complete the gift" row. */
  giftRow?: ReactNode
}) {
  const {
    cart,
    mutating,
    error,
    loadError,
    refreshCart,
    updateItem,
    removeItem,
    undoRemove,
    lastRemoved,
    startEditing,
  } = useCart()

  useEffect(() => {
    void refreshCart()
  }, [refreshCart])

  const activeCart = cart ?? initialCart
  const activeLoadError = !activeCart ? loadError || initialError : null

  return (
    <div className={styles.page}>
      <div className={styles.headingRow}>
        <h1 className={styles.heading}>Shopping cart</h1>
        {activeCart && (
          <p className={styles.countText}>
            {activeCart.count} {activeCart.count === 1 ? "item" : "items"}
          </p>
        )}
      </div>

      {error && (
        <p className={styles.errorBox} role="alert">
          {error}
        </p>
      )}

      {lastRemoved && (
        <div className={styles.undoBanner} role="status" data-testid="cart-undo-banner">
          <span>Removed {lastRemoved.title} from your cart.</span>
          <Button
            variant="secondary"
            size="sm"
            iconLeft={<RotateCcw size={14} aria-hidden="true" />}
            onClick={() => void undoRemove()}
            disabled={mutating}
            data-testid="cart-undo-btn"
          >
            Undo
          </Button>
        </div>
      )}

      {activeLoadError || !activeCart ? (
        <ErrorState
          title="Could not load your cart"
          description={activeLoadError || "Please try again in a moment."}
          action={
            <Button variant="secondary" size="sm" onClick={() => void refreshCart()}>
              Try again
            </Button>
          }
        />
      ) : activeCart.items.length === 0 ? (
        <EmptyState
          icon={<ShoppingBag size={36} aria-hidden="true" />}
          title="Your cart is empty"
          description="Personalize a keepsake gift or pick a printed sweatshirt to get started."
        >
          <LinkButton href="/shop/ornament" variant="primary" size="lg">
            Shop personalized gifts
          </LinkButton>
        </EmptyState>
      ) : (
        <div className={styles.grid}>
          <section aria-label="Cart items" className={styles.itemsCard}>
            {activeCart.items.map((item) => (
              <div key={item.id} className={styles.lineWrap}>
                <CartLineItem
                  item={item}
                  disabled={mutating}
                  onQuantityChange={(lineId, quantity) => void updateItem(lineId, { quantity })}
                  onRemove={(lineId) => void removeItem(lineId)}
                  onEdit={(target) => startEditing(target)}
                />
                {arrivalLabels[item.product_id] && (
                  <p className={styles.lineArrival} data-testid="cart-line-arrival">
                    <Truck size={14} aria-hidden="true" />
                    <span>{arrivalLabels[item.product_id]}</span>
                  </p>
                )}
              </div>
            ))}
          </section>

          <aside aria-label="Order summary" className={styles.summaryCard}>
            <h2 className={styles.summaryTitle}>Order summary</h2>
            <CartSummary cart={activeCart} />
            <LinkButton
              href="/checkout"
              variant="primary"
              size="lg"
              fullWidth
              data-testid="proceed-to-checkout"
            >
              Proceed to checkout
            </LinkButton>
            {trustItems.length > 0 && (
              <ul className={styles.trustList} data-testid="cart-trust-strip">
                {trustItems.map((t) => (
                  <li key={t.lead} className={styles.trustItem}>
                    <TrustIcon icon={t.icon} size={16} className={styles.trustIcon} />
                    <span>
                      <strong className={styles.trustLead}>{t.lead}</strong>
                      {t.detail ? ` ${t.detail}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <LinkButton href="/shop/ornament" variant="secondary" size="md" fullWidth>
              Continue shopping
            </LinkButton>
            <Link href="/support" className={styles.helpLink} data-testid="need-help-link">
              <HelpCircle size={15} aria-hidden="true" />
              <span>Need help? Contact support</span>
            </Link>
          </aside>
        </div>
      )}

      {activeCart && activeCart.items.length > 0 && giftRow}
    </div>
  )
}
