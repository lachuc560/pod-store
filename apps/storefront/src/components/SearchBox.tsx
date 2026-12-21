"use client"

import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { Suspense, useEffect, useId, useState, type ComponentType } from "react"
import type { SearchBoxInteractiveProps } from "./SearchBoxInteractive"
import styles from "./SearchBox.module.css"

export interface SearchBoxProps {
  trendingTerms: string[]
  initialQuery?: string
}

function formatSearchPlaceholder(term: string | undefined): string {
  if (!term) return "Search personalized gifts, mugs, ornaments..."
  return `Search "${term}"...`
}

/**
 * Reads `q` from the URL on the search page and reports it to the box. It lives in its own
 * Suspense boundary because `useSearchParams` would otherwise opt every statically rendered
 * page that carries the header out of prerendering. Server HTML renders the empty box; the
 * query appears once the client hydrates.
 */
function SearchPageQuerySync({ onQuery }: { onQuery: (q: string) => void }) {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const urlQuery = pathname === "/search" ? (searchParams.get("q") ?? "") : null
  useEffect(() => {
    if (urlQuery !== null) onQuery(urlQuery)
  }, [urlQuery, onQuery])
  return null
}

export function SearchBox({ trendingTerms, initialQuery = "" }: SearchBoxProps) {
  const router = useRouter()
  const inputId = useId()
  const [query, setQuery] = useState(initialQuery)
  const [focused, setFocused] = useState(false)
  const [placeholderIndex, setPlaceholderIndex] = useState(0)
  const [activated, setActivated] = useState(false)
  const [InteractiveComp, setInteractiveComp] =
    useState<ComponentType<SearchBoxInteractiveProps> | null>(null)

  // Static first value on the server (zero CLS / hydration mismatch);
  // cycles only in the browser when unfocused, empty, and reduced motion is off.
  useEffect(() => {
    if (trendingTerms.length <= 1 || focused || query.length > 0 || activated) return
    if (
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return
    }
    const timer = window.setInterval(() => {
      setPlaceholderIndex((prev) => (prev + 1) % trendingTerms.length)
    }, 3500)
    return () => window.clearInterval(timer)
  }, [trendingTerms.length, focused, query.length, activated])

  useEffect(() => {
    if (!activated || InteractiveComp) return
    let active = true
    void import("./SearchBoxInteractive").then((m) => {
      if (active) setInteractiveComp(() => m.SearchBoxInteractive)
    })
    return () => {
      active = false
    }
  }, [activated, InteractiveComp])

  // Once the interactive box has taken over it owns the typed text, so the URL is only
  // synced into the lightweight box the header renders first.
  if (InteractiveComp) {
    return (
      <InteractiveComp
        trendingTerms={trendingTerms}
        initialQuery={query}
        autoOpen
        autoFocus
      />
    )
  }

  const querySync = (
    <Suspense fallback={null}>
      <SearchPageQuerySync onQuery={setQuery} />
    </Suspense>
  )

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    const clean = query.trim()
    router.push(clean ? `/search?q=${encodeURIComponent(clean)}` : "/search")
  }

  const placeholderText = formatSearchPlaceholder(trendingTerms[placeholderIndex])

  return (
    <div className={styles.searchWrap} data-testid="site-search">
      <form role="search" action="/search" method="GET" className={styles.form} onSubmit={handleSubmit}>
        <label htmlFor={inputId} className="sr-only">
          Search gifts, apparel, and home decor
        </label>
        <input
          id={inputId}
          name="q"
          type="search"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={false}
          className={styles.input}
          placeholder={placeholderText}
          value={query}
          onFocus={() => {
            setFocused(true)
            setActivated(true)
          }}
          onBlur={() => setFocused(false)}
          onChange={(e) => {
            setQuery(e.target.value)
            setActivated(true)
          }}
          autoComplete="off"
        />
        <button type="submit" className={styles.submitBtn} aria-label="Search">
          <svg
            width={18}
            height={18}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.3-4.3" />
          </svg>
        </button>
      </form>
      {querySync}
    </div>
  )
}
