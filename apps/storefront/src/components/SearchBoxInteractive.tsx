"use client"

import { Clock, Search, TrendingUp, X } from "lucide-react"
import { useRouter } from "next/navigation"
import { useEffect, useId, useMemo, useRef, useState } from "react"
import { formatPriceUsd, productHref } from "@/lib/filters"
import type { SearchProductHit } from "@/lib/search"
import { StoreImage } from "@/ui/StoreImage"
import styles from "./SearchBox.module.css"

const RECENT_STORAGE_KEY = "pod_store_recent_searches"
const MAX_RECENT = 5

interface SuggestionItem {
  id: string
  kind: "recent" | "trending" | "product" | "query"
  label: string
  href: string
  queryToSave?: string
  thumbnail?: string | null
  price?: number
}

function readRecentSearches(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed
          .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
          .slice(0, MAX_RECENT)
      : []
  } catch {
    return []
  }
}

function saveRecentSearch(term: string): string[] {
  const clean = term.trim()
  if (!clean) return readRecentSearches()
  const existing = readRecentSearches().filter((t) => t.toLowerCase() !== clean.toLowerCase())
  const next = [clean, ...existing].slice(0, MAX_RECENT)
  try {
    window.localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(next))
  } catch {
    // Ignore storage errors
  }
  return next
}

export interface SearchBoxInteractiveProps {
  trendingTerms: string[]
  initialQuery?: string
  autoOpen?: boolean
  autoFocus?: boolean
}

export function SearchBoxInteractive({
  trendingTerms,
  initialQuery = "",
  autoOpen = false,
  autoFocus = false,
}: SearchBoxInteractiveProps) {
  const router = useRouter()
  const inputId = useId()
  const listboxId = useId()
  const wrapRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const [query, setQuery] = useState(initialQuery)
  const [open, setOpen] = useState(autoOpen)
  const [recent, setRecent] = useState<string[]>([])
  const [hits, setHits] = useState<SearchProductHit[]>([])
  const [loading, setLoading] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)

  useEffect(() => {
    setRecent(readRecentSearches())
    if (autoFocus) {
      inputRef.current?.focus()
      const len = inputRef.current?.value.length ?? 0
      inputRef.current?.setSelectionRange(len, len)
    }
  }, [autoFocus])

  useEffect(() => {
    if (!open) return
    function onPointerDown(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false)
        setActiveIndex(-1)
      }
    }
    document.addEventListener("mousedown", onPointerDown)
    return () => document.removeEventListener("mousedown", onPointerDown)
  }, [open])

  useEffect(() => {
    const trimmed = query.trim()
    if (!trimmed) {
      setHits([])
      setLoading(false)
      return
    }

    const controller = new AbortController()
    const timer = setTimeout(async () => {
      setLoading(true)
      try {
        const res = await fetch(
          `/api/search?q=${encodeURIComponent(trimmed)}&limit=5`,
          { signal: controller.signal }
        )
        if (!res.ok) {
          setHits([])
        } else {
          const data = (await res.json()) as { hits?: SearchProductHit[] }
          setHits(Array.isArray(data.hits) ? data.hits : [])
        }
      } catch (err) {
        if ((err as Error).name !== "AbortError") {
          setHits([])
        }
      } finally {
        setLoading(false)
      }
    }, 180)

    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [query])

  const trimmedQuery = query.trim()

  const items: SuggestionItem[] = useMemo(() => {
    const list: SuggestionItem[] = []
    if (!trimmedQuery) {
      for (const term of recent) {
        list.push({
          id: `recent-${term}`,
          kind: "recent",
          label: term,
          href: `/search?q=${encodeURIComponent(term)}`,
          queryToSave: term,
        })
      }
      for (const term of trendingTerms.slice(0, 6)) {
        list.push({
          id: `trend-${term}`,
          kind: "trending",
          label: term,
          href: `/search?q=${encodeURIComponent(term)}`,
          queryToSave: term,
        })
      }
      return list
    }

    for (const hit of hits) {
      list.push({
        id: `hit-${hit.id}`,
        kind: "product",
        label: hit.title,
        href: productHref(hit),
        thumbnail: hit.thumbnail,
        price: hit.price_min,
      })
    }

    const matchingTrends = trendingTerms
      .filter((t) => t.toLowerCase().includes(trimmedQuery.toLowerCase()))
      .slice(0, 3)

    for (const term of matchingTrends) {
      list.push({
        id: `trend-${term}`,
        kind: "trending",
        label: term,
        href: `/search?q=${encodeURIComponent(term)}`,
        queryToSave: term,
      })
    }

    list.push({
      id: "search-all",
      kind: "query",
      label: `Search all results for "${trimmedQuery}"`,
      href: `/search?q=${encodeURIComponent(trimmedQuery)}`,
      queryToSave: trimmedQuery,
    })

    return list
  }, [trimmedQuery, recent, trendingTerms, hits])

  useEffect(() => {
    setActiveIndex(-1)
  }, [trimmedQuery, hits.length])

  function navigateToSuggestion(item: SuggestionItem) {
    if (item.queryToSave) {
      setRecent(saveRecentSearch(item.queryToSave))
      setQuery(item.queryToSave)
    }
    setOpen(false)
    setActiveIndex(-1)
    router.push(item.href)
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (open && activeIndex >= 0 && items[activeIndex]) {
      navigateToSuggestion(items[activeIndex])
      return
    }
    const clean = query.trim()
    if (clean) {
      setRecent(saveRecentSearch(clean))
    }
    setOpen(false)
    setActiveIndex(-1)
    router.push(clean ? `/search?q=${encodeURIComponent(clean)}` : "/search")
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      setOpen(true)
      setActiveIndex(0)
      return
    }
    if (!open) return

    if (e.key === "ArrowDown") {
      e.preventDefault()
      if (items.length > 0) {
        setActiveIndex((prev) => (prev + 1) % items.length)
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      if (items.length > 0) {
        setActiveIndex((prev) => (prev <= 0 ? items.length - 1 : prev - 1))
      }
    } else if (e.key === "Escape") {
      e.preventDefault()
      setOpen(false)
      setActiveIndex(-1)
    }
  }

  function handleClearRecent() {
    setRecent([])
    try {
      window.localStorage.removeItem(RECENT_STORAGE_KEY)
    } catch {
      // Ignore storage errors
    }
  }

  const recentItems = items.filter((i) => i.kind === "recent")
  const trendingItems = items.filter((i) => i.kind === "trending")
  const productItems = items.filter((i) => i.kind === "product")
  const queryItems = items.filter((i) => i.kind === "query")

  function indexOfItem(id: string): number {
    return items.findIndex((x) => x.id === id)
  }

  return (
    <div ref={wrapRef} className={styles.searchWrap} data-testid="site-search">
      <form role="search" className={styles.form} onSubmit={handleSubmit}>
        <label htmlFor={inputId} className="sr-only">
          Search gifts, apparel, and home decor
        </label>
        <input
          ref={inputRef}
          id={inputId}
          type="search"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={open ? listboxId : undefined}
          aria-activedescendant={
            open && activeIndex >= 0 && items[activeIndex]
              ? `${listboxId}-${items[activeIndex].id}`
              : undefined
          }
          className={styles.input}
          placeholder="Search gifts for mom, ornaments, mugs..."
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value)
            setOpen(true)
          }}
          onKeyDown={handleKeyDown}
          autoComplete="off"
        />
        {query && (
          <button
            type="button"
            className={styles.clearBtn}
            aria-label="Clear search"
            onClick={() => {
              setQuery("")
              setHits([])
              inputRef.current?.focus()
            }}
          >
            <X size={16} aria-hidden="true" />
          </button>
        )}
        <button type="submit" className={styles.submitBtn} aria-label="Search">
          <Search size={18} aria-hidden="true" />
        </button>
      </form>

      {open && (
        <div
          id={listboxId}
          role="listbox"
          aria-label="Search suggestions"
          className={styles.dropdown}
          data-testid="search-suggestions"
        >
          {!trimmedQuery && recentItems.length > 0 && (
            <div className={styles.section}>
              <div className={styles.sectionHeader}>
                <p className={styles.sectionLabel}>Recent searches</p>
                <button type="button" className={styles.clearRecent} onClick={handleClearRecent}>
                  Clear
                </button>
              </div>
              <ul className={styles.list}>
                {recentItems.map((item) => {
                  const idx = indexOfItem(item.id)
                  const isActive = idx === activeIndex
                  return (
                    <li
                      key={item.id}
                      id={`${listboxId}-${item.id}`}
                      role="option"
                      aria-selected={isActive}
                    >
                      <button
                        type="button"
                        className={[styles.itemBtn, isActive ? styles.itemActive : ""]
                          .filter(Boolean)
                          .join(" ")}
                        onMouseEnter={() => setActiveIndex(idx)}
                        onMouseDown={(e) => {
                          e.preventDefault()
                          navigateToSuggestion(item)
                        }}
                      >
                        <Clock size={16} className={styles.itemIcon} aria-hidden="true" />
                        <span>{item.label}</span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </div>
          )}

          {trimmedQuery && (
            <div className={styles.section}>
              <div className={styles.sectionHeader}>
                <p className={styles.sectionLabel}>Matching products</p>
              </div>
              {loading ? (
                <p className={styles.statusRow}>Searching...</p>
              ) : productItems.length === 0 ? (
                <p className={styles.statusRow}>No instant product matches.</p>
              ) : (
                <ul className={styles.list}>
                  {productItems.map((item) => {
                    const idx = indexOfItem(item.id)
                    const isActive = idx === activeIndex
                    return (
                      <li
                        key={item.id}
                        id={`${listboxId}-${item.id}`}
                        role="option"
                        aria-selected={isActive}
                      >
                        <button
                          type="button"
                          className={[styles.itemBtn, isActive ? styles.itemActive : ""]
                            .filter(Boolean)
                            .join(" ")}
                          onMouseEnter={() => setActiveIndex(idx)}
                          onMouseDown={(e) => {
                            e.preventDefault()
                            navigateToSuggestion(item)
                          }}
                        >
                          {item.thumbnail && (
                            <StoreImage
                              src={item.thumbnail}
                              alt=""
                              width={40}
                              height={40}
                              className={styles.thumb}
                            />
                          )}
                          <span className={styles.hitInfo}>
                            <span className={styles.hitTitle}>{item.label}</span>
                            {typeof item.price === "number" && (
                              <span className={styles.hitPrice}>{formatPriceUsd(item.price)}</span>
                            )}
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          )}

          {trendingItems.length > 0 && (
            <div className={styles.section}>
              <div className={styles.sectionHeader}>
                <p className={styles.sectionLabel}>Trending searches</p>
              </div>
              <ul className={styles.list}>
                {trendingItems.map((item) => {
                  const idx = indexOfItem(item.id)
                  const isActive = idx === activeIndex
                  return (
                    <li
                      key={item.id}
                      id={`${listboxId}-${item.id}`}
                      role="option"
                      aria-selected={isActive}
                    >
                      <button
                        type="button"
                        className={[styles.itemBtn, isActive ? styles.itemActive : ""]
                          .filter(Boolean)
                          .join(" ")}
                        onMouseEnter={() => setActiveIndex(idx)}
                        onMouseDown={(e) => {
                          e.preventDefault()
                          navigateToSuggestion(item)
                        }}
                      >
                        <TrendingUp size={16} className={styles.itemIcon} aria-hidden="true" />
                        <span>{item.label}</span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </div>
          )}

          {queryItems.length > 0 && (
            <div className={styles.section}>
              <ul className={styles.list}>
                {queryItems.map((item) => {
                  const idx = indexOfItem(item.id)
                  const isActive = idx === activeIndex
                  return (
                    <li
                      key={item.id}
                      id={`${listboxId}-${item.id}`}
                      role="option"
                      aria-selected={isActive}
                    >
                      <button
                        type="button"
                        className={[styles.itemBtn, isActive ? styles.itemActive : ""]
                          .filter(Boolean)
                          .join(" ")}
                        onMouseEnter={() => setActiveIndex(idx)}
                        onMouseDown={(e) => {
                          e.preventDefault()
                          navigateToSuggestion(item)
                        }}
                      >
                        <Search size={16} className={styles.itemIcon} aria-hidden="true" />
                        <span>{item.label}</span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
