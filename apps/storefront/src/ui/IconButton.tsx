import type { ButtonHTMLAttributes, ReactNode } from "react"
import styles from "./IconButton.module.css"

function SpinnerIcon({ className }: { className?: string }) {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M21 12a9 9 0 1 1-6.219-8.56" />
    </svg>
  )
}

export type IconButtonVariant = "ghost" | "secondary" | "primary" | "destructive"
export type IconButtonSize = "sm" | "md" | "lg"

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string
  variant?: IconButtonVariant
  size?: IconButtonSize
  selected?: boolean
  loading?: boolean
  error?: boolean
  badgeCount?: number
  children: ReactNode
}

export function IconButton({
  label,
  variant = "ghost",
  size = "md",
  selected = false,
  loading = false,
  error = false,
  disabled = false,
  badgeCount,
  className,
  type = "button",
  children,
  ...rest
}: IconButtonProps) {
  const classes = [
    styles.iconButton,
    styles[variant],
    styles[size],
    selected ? styles.selected : "",
    error ? styles.error : "",
    className || "",
  ]
    .filter(Boolean)
    .join(" ")

  return (
    <button
      type={type}
      aria-label={label}
      aria-pressed={selected ? true : rest["aria-pressed"]}
      aria-busy={loading || undefined}
      aria-invalid={error || undefined}
      disabled={disabled || loading}
      className={classes}
      {...rest}
    >
      {loading ? <SpinnerIcon className={styles.spinner} /> : children}
      {typeof badgeCount === "number" && (
        <span className={styles.badge} aria-hidden="true">
          {badgeCount > 99 ? "99+" : badgeCount}
        </span>
      )}
    </button>
  )
}
