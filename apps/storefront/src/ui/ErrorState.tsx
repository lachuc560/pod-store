import { AlertCircle } from "lucide-react"
import type { ReactNode } from "react"
import styles from "./ErrorState.module.css"

export interface ErrorStateProps {
  title: string
  description: string
  action?: ReactNode
  className?: string
}

export function ErrorState({ title, description, action, className }: ErrorStateProps) {
  return (
    <div
      role="alert"
      className={[styles.error, className || ""].filter(Boolean).join(" ")}
    >
      <AlertCircle size={20} className={styles.icon} aria-hidden="true" />
      <div className={styles.body}>
        <p className={styles.title}>{title}</p>
        <p className={styles.description}>{description}</p>
        {action && <div className={styles.actions}>{action}</div>}
      </div>
    </div>
  )
}
