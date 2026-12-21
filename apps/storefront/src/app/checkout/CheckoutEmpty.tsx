"use client"

import { ShoppingBag } from "lucide-react"
import { LinkButton } from "@/ui/Button"
import { EmptyState } from "@/ui/EmptyState"
import styles from "./page.module.css"

export function CheckoutEmpty() {
  return (
    <div className={styles.page}>
      <div className={styles.emptyWrap} data-testid="checkout-empty">
        <h1 className={styles.heading}>Checkout</h1>
        <EmptyState
          icon={<ShoppingBag size={36} aria-hidden="true" />}
          title="Your cart is empty"
          description="Add a personalized gift or printed apparel item before checking out."
        >
          <LinkButton href="/shop/ornament" variant="primary" size="lg">
            Back to shop
          </LinkButton>
        </EmptyState>
      </div>
    </div>
  )
}
