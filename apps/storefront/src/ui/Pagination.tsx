"use client"

import { ChevronLeft, ChevronRight } from "lucide-react"
import { LISTING_LIMITS, type ListingLimit } from "@/lib/filters"
import { Listbox } from "./Listbox"
import styles from "./Pagination.module.css"

export interface PaginationProps {
  page: number
  total: number
  limit: ListingLimit
  hasMore?: boolean
  onPageChange: (page: number) => void
  onLimitChange: (limit: ListingLimit) => void
  className?: string
}

function buildPageNumbers(current: number, totalPages: number): Array<number | "ellipsis"> {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1)
  }
  const result: Array<number | "ellipsis"> = [1]
  const start = Math.max(2, current - 1)
  const end = Math.min(totalPages - 1, current + 1)
  if (start > 2) result.push("ellipsis")
  for (let p = start; p <= end; p++) result.push(p)
  if (end < totalPages - 1) result.push("ellipsis")
  result.push(totalPages)
  return result
}

const LIMIT_OPTIONS = LISTING_LIMITS.map((n) => ({
  value: String(n),
  label: `${n} per page`,
}))

export function Pagination({
  page,
  total,
  limit,
  hasMore,
  onPageChange,
  onLimitChange,
  className,
}: PaginationProps) {
  const totalPages = Math.max(1, Math.ceil(total / limit))
  const nextDisabled = hasMore !== undefined ? !hasMore : page >= totalPages
  if (totalPages <= 1 && page <= 1 && !hasMore) {
    return null
  }
  const pages = buildPageNumbers(page, totalPages)

  return (
    <div className={[styles.bar, className || ""].filter(Boolean).join(" ")}>
      <nav aria-label="Pagination" className={styles.pages}>
        <button
          type="button"
          className={styles.pageButton}
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          aria-label="Previous page"
        >
          <ChevronLeft size={16} aria-hidden="true" />
          <span>Previous</span>
        </button>

        {pages.map((entry, idx) =>
          entry === "ellipsis" ? (
            <span key={`e-${idx}`} className={styles.ellipsis} aria-hidden="true">
              ...
            </span>
          ) : (
            <button
              key={entry}
              type="button"
              className={[styles.pageButton, entry === page ? styles.pageCurrent : ""]
                .filter(Boolean)
                .join(" ")}
              aria-current={entry === page ? "page" : undefined}
              aria-label={`Page ${entry}`}
              onClick={() => onPageChange(entry)}
            >
              {entry}
            </button>
          )
        )}

        <button
          type="button"
          className={styles.pageButton}
          disabled={nextDisabled}
          onClick={() => onPageChange(page + 1)}
          aria-label="Next page"
        >
          <span>Next</span>
          <ChevronRight size={16} aria-hidden="true" />
        </button>
      </nav>

      <div className={styles.perPage}>
        <span className={styles.perPageLabel}>Show</span>
        <Listbox
          label="Items per page"
          hideLabel
          size="sm"
          alignRight
          options={LIMIT_OPTIONS}
          value={String(limit)}
          onChange={(val) => {
            const parsed = Number.parseInt(val, 10)
            if (parsed === 20 || parsed === 40 || parsed === 60) {
              onLimitChange(parsed)
            }
          }}
          testId="per-page"
        />
      </div>
    </div>
  )
}
