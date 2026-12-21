"use client"

import { RotateCcw } from "lucide-react"
import { Button, LinkButton } from "@/ui/Button"
import styles from "./not-found.module.css"

/**
 * Route error boundary. Shows no text from the error itself (server messages can carry
 * internal details); the shopper gets a retry, a way home and a search.
 */
export default function RouteError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <div className={styles.page} data-testid="route-error-page">
      <section className={styles.lead} aria-labelledby="route-error-heading" role="alert">
        <p className={styles.eyebrow}>Something went wrong</p>
        <h1 id="route-error-heading" className={styles.heading}>
          This page did not load
        </h1>
        <p className={styles.copy}>
          It is usually a short hiccup on our side. Try again, or keep shopping from the home
          page. Your cart is saved.
        </p>
        <div className={styles.actions}>
          <Button
            variant="primary"
            size="lg"
            iconLeft={<RotateCcw size={18} aria-hidden="true" />}
            onClick={() => retry()}
            data-testid="route-error-retry"
          >
            Try again
          </Button>
          <LinkButton href="/" variant="secondary" size="lg">
            Go to the home page
          </LinkButton>
          <LinkButton href="/search" variant="ghost" size="lg">
            Search gifts
          </LinkButton>
        </div>
      </section>
    </div>
  )
}
