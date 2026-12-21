import { SearchX } from "lucide-react"
import type { ReactNode } from "react"
import styles from "./EmptyState.module.css"

export interface EmptyStateProps {
  title: string
  description: string
  icon?: ReactNode
  children?: ReactNode
  testId?: string
  className?: string
}

export function EmptyState({
  title,
  description,
  icon,
  children,
  testId = "empty-state",
  className,
}: EmptyStateProps) {
  return (
    <section
      className={[styles.empty, className || ""].filter(Boolean).join(" ")}
      data-testid={testId}
    >
      <div className={styles.iconWrap} aria-hidden="true">
        {icon ?? <SearchX size={24} />}
      </div>
      <h2 className={styles.title}>{title}</h2>
      <p className={styles.description}>{description}</p>
      {children && <div className={styles.actions}>{children}</div>}
    </section>
  )
}
