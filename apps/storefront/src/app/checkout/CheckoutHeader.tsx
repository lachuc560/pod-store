import { CircleHelp, Lock } from "lucide-react"
import styles from "./CheckoutHeader.module.css"

/** True for /checkout and anything under it. */
export function isCheckoutPath(pathname: string | null): boolean {
  if (!pathname) return false
  return pathname === "/checkout" || pathname.startsWith("/checkout/")
}

/**
 * The header on checkout: logo, a security note and a help link. No search, trending
 * chips or category navigation, so nothing pulls the shopper out of paying.
 */
export function CheckoutHeader({ storeName }: { storeName: string }) {
  return (
    <header className={styles.header} data-testid="site-header" data-variant="checkout">
      <div className={styles.bar}>
        <a href="/" className={styles.logo}>
          <span>{storeName}</span>
          <span className={styles.logoAccent} aria-hidden="true">
            .
          </span>
        </a>
        <div className={styles.meta}>
          <span className={styles.secure} data-testid="checkout-header-secure">
            <Lock size={16} aria-hidden="true" />
            <span>Encrypted checkout</span>
          </span>
          <a href="/support" className={styles.help} data-testid="checkout-header-help">
            <CircleHelp size={16} aria-hidden="true" />
            <span>Help</span>
          </a>
        </div>
      </div>
    </header>
  )
}
