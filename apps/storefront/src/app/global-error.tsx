"use client"

import "@pod-store/tokens/tokens.css"
import "./globals.css"
import styles from "./not-found.module.css"

/**
 * Replaces the root layout when the layout itself fails, so it carries its own html and
 * body. No error text from the server is shown.
 */
export default function GlobalError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="en">
      <body>
        <title>Something went wrong</title>
        <main id="main-content" className={styles.page} data-testid="global-error-page">
          <section className={styles.lead} aria-labelledby="global-error-heading" role="alert">
            <p className={styles.eyebrow}>Something went wrong</p>
            <h1 id="global-error-heading" className={styles.heading}>
              The store did not load
            </h1>
            <p className={styles.copy}>
              It is usually a short hiccup on our side. Try again in a moment. Your cart is
              saved.
            </p>
            <div className={styles.actions}>
              <button type="button" className={styles.searchButton} onClick={() => retry()}>
                Try again
              </button>
              <a href="/" className={styles.categoryLink}>
                Go to the home page
              </a>
            </div>
          </section>
        </main>
      </body>
    </html>
  )
}
