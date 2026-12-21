import styles from "./Skeleton.module.css"

export interface SkeletonProps {
  variant?: "text" | "circle" | "block" | "card"
  className?: string
  label?: string
}

export function Skeleton({ variant = "text", className, label }: SkeletonProps) {
  if (variant === "card") {
    return (
      <div
        className={[styles.card, className || ""].filter(Boolean).join(" ")}
        role="status"
        aria-label={label || "Loading product"}
      >
        <span className={[styles.skeleton, styles.cardImage].join(" ")} aria-hidden="true" />
        <span className={[styles.skeleton, styles.cardLineWide].join(" ")} aria-hidden="true" />
        <span className={[styles.skeleton, styles.cardLineShort].join(" ")} aria-hidden="true" />
      </div>
    )
  }

  return (
    <span
      className={[styles.skeleton, styles[variant], className || ""].filter(Boolean).join(" ")}
      role="status"
      aria-label={label || "Loading"}
    />
  )
}
