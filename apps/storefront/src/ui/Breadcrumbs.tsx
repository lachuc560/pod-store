import { ChevronRight } from "lucide-react"
import styles from "./Breadcrumbs.module.css"

export interface BreadcrumbItem {
  label: string
  href?: string
}

export interface BreadcrumbsProps {
  items: BreadcrumbItem[]
  className?: string
}

export function Breadcrumbs({ items, className }: BreadcrumbsProps) {
  if (items.length === 0) return null

  return (
    <nav aria-label="Breadcrumb" className={[styles.nav, className || ""].filter(Boolean).join(" ")}>
      <ol className={styles.list}>
        {items.map((item, idx) => {
          const isFirst = idx === 0
          const isLast = idx === items.length - 1
          const isMiddle = !isFirst && !isLast
          const itemClass = [
            styles.item,
            isFirst ? styles.firstItem : "",
            isMiddle ? styles.middleItem : "",
            isLast ? styles.lastItem : "",
          ]
            .filter(Boolean)
            .join(" ")
          return (
            <li key={`${item.label}-${idx}`} className={itemClass}>
              {idx > 0 && <ChevronRight size={14} className={styles.separator} aria-hidden="true" />}
              {item.href && !isLast ? (
                <a href={item.href} className={styles.link} title={item.label}>
                  <span className={styles.crumbText}>{item.label}</span>
                </a>
              ) : (
                <span
                  className={styles.current}
                  aria-current={isLast ? "page" : undefined}
                  title={item.label}
                >
                  <span className={styles.crumbText}>{item.label}</span>
                </span>
              )}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
