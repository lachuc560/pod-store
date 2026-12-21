"use client"

import { RotateCcw } from "lucide-react"
import { Button, LinkButton } from "@/ui/Button"
import { Drawer } from "@/ui/Drawer"
import { ErrorState } from "@/ui/ErrorState"
import { useCart } from "./CartContext"
import styles from "./CartDrawer.module.css"
import { CartLineItem } from "./CartLineItem"
import { CartSummary } from "./CartSummary"

export function CartDrawer() {
  const {
    cart,
    mutating,
    error,
    loadError,
    drawerOpen,
    closeDrawer,
    refreshCart,
    updateItem,
    removeItem,
    undoRemove,
    lastRemoved,
    startEditing,
  } = useCart()

  const items = cart?.items ?? []
  const count = cart?.count ?? 0

  return (
    <Drawer
      open={drawerOpen}
      onClose={closeDrawer}
      title={`Your cart (${count})`}
      side="right"
      testId="cart-drawer"
      footer={
        cart && items.length > 0 ? (
          <div className={styles.footerStack}>
            <CartSummary cart={cart} />
            <div className={styles.footerActions}>
              <LinkButton
                href="/checkout"
                variant="primary"
                size="lg"
                fullWidth
                onClick={closeDrawer}
                data-testid="drawer-checkout"
              >
                Checkout
              </LinkButton>
              <LinkButton
                href="/cart"
                variant="secondary"
                size="md"
                fullWidth
                onClick={closeDrawer}
                data-testid="drawer-view-cart"
              >
                Review cart
              </LinkButton>
            </div>
          </div>
        ) : undefined
      }
    >
      {error && (
        <p className={styles.errorBox} role="alert">
          {error}
        </p>
      )}

      {lastRemoved && (
        <div className={styles.undoBanner} role="status" data-testid="cart-undo-banner">
          <span>Removed {lastRemoved.title}.</span>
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

      {loadError && !cart ? (
        <ErrorState
          title="Could not load cart"
          description={loadError}
          action={
            <Button variant="secondary" size="sm" onClick={() => void refreshCart()}>
              Try again
            </Button>
          }
        />
      ) : items.length === 0 ? (
        <div className={styles.empty} data-testid="cart-drawer-empty">
          <p className={styles.emptyText}>Your cart is empty.</p>
          <LinkButton href="/shop/ornament" variant="primary" onClick={closeDrawer}>
            Browse personalized gifts
          </LinkButton>
        </div>
      ) : (
        <div className={styles.list}>
          {items.map((item) => (
            <CartLineItem
              key={item.id}
              item={item}
              disabled={mutating}
              onQuantityChange={(lineId, quantity) => void updateItem(lineId, { quantity })}
              onRemove={(lineId) => void removeItem(lineId)}
              onEdit={(target) => {
                closeDrawer()
                startEditing(target)
              }}
              onNavigate={closeDrawer}
            />
          ))}
        </div>
      )}
    </Drawer>
  )
}
