import type { ButtonHTMLAttributes, ReactNode } from "react"
import styles from "./Button.module.css"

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

export type ButtonVariant = "primary" | "secondary" | "ghost" | "destructive"
export type ButtonSize = "sm" | "md" | "lg"

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  loading?: boolean
  selected?: boolean
  error?: boolean
  fullWidth?: boolean
  iconLeft?: ReactNode
  iconRight?: ReactNode
}

export function Button({
  variant = "primary",
  size = "md",
  loading = false,
  selected = false,
  error = false,
  fullWidth = false,
  disabled = false,
  iconLeft,
  iconRight,
  className,
  type = "button",
  children,
  ...rest
}: ButtonProps) {
  const isDisabled = disabled || loading
  const classes = [
    styles.button,
    styles[variant],
    styles[size],
    fullWidth ? styles.fullWidth : "",
    selected ? styles.selected : "",
    error ? styles.error : "",
    loading ? styles.loading : "",
    className || "",
  ]
    .filter(Boolean)
    .join(" ")

  return (
    <button
      type={type}
      className={classes}
      disabled={isDisabled}
      aria-busy={loading || undefined}
      aria-pressed={selected ? true : rest["aria-pressed"]}
      aria-invalid={error || undefined}
      {...rest}
    >
      {loading ? (
        <SpinnerIcon className={styles.spinner} />
      ) : (
        iconLeft
      )}
      <span>{children}</span>
      {!loading && iconRight}
    </button>
  )
}

export interface LinkButtonProps {
  href: string
  variant?: ButtonVariant
  size?: ButtonSize
  fullWidth?: boolean
  iconLeft?: ReactNode
  iconRight?: ReactNode
  className?: string
  onClick?: () => void
  "data-testid"?: string
  children: ReactNode
}

export function LinkButton({
  href,
  variant = "primary",
  size = "md",
  fullWidth = false,
  iconLeft,
  iconRight,
  className,
  onClick,
  "data-testid": testId,
  children,
}: LinkButtonProps) {
  const classes = [
    styles.button,
    styles[variant],
    styles[size],
    fullWidth ? styles.fullWidth : "",
    className || "",
  ]
    .filter(Boolean)
    .join(" ")

  return (
    <a href={href} className={classes} onClick={onClick} data-testid={testId}>
      {iconLeft}
      <span>{children}</span>
      {iconRight}
    </a>
  )
}
