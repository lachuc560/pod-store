import { X } from "lucide-react"
import type { ReactNode } from "react"
import styles from "./Chip.module.css"

export interface ChipProps {
  children: ReactNode
  href?: string
  onClick?: () => void
  onRemove?: () => void
  removeLabel?: string
  selected?: boolean
  disabled?: boolean
  error?: boolean
  count?: number
  className?: string
  testId?: string
}

export function Chip({
  children,
  href,
  onClick,
  onRemove,
  removeLabel,
  selected = false,
  disabled = false,
  error = false,
  count,
  className,
  testId,
}: ChipProps) {
  if (onRemove) {
    return (
      <span className={[styles.removable, className || ""].filter(Boolean).join(" ")} data-testid={testId}>
        <span>{children}</span>
        <button
          type="button"
          className={styles.removeButton}
          onClick={onRemove}
          disabled={disabled}
          aria-label={removeLabel || `Remove ${typeof children === "string" ? children : "filter"}`}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </span>
    )
  }

  const classes = [
    styles.chip,
    selected ? styles.selected : "",
    error ? styles.error : "",
    disabled ? styles.disabled : "",
    className || "",
  ]
    .filter(Boolean)
    .join(" ")

  const content = (
    <>
      <span>{children}</span>
      {typeof count === "number" && <span className={styles.count}>({count})</span>}
    </>
  )

  if (href && !disabled) {
    return (
      <a
        href={href}
        className={classes}
        aria-current={selected ? "page" : undefined}
        data-testid={testId}
      >
        {content}
      </a>
    )
  }

  return (
    <button
      type="button"
      className={classes}
      onClick={onClick}
      disabled={disabled}
      aria-pressed={selected}
      data-testid={testId}
    >
      {content}
    </button>
  )
}
