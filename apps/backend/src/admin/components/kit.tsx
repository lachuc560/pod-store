import { Alert, Button, Container, Heading, Input, Skeleton, Text, clx } from "@medusajs/ui"
import type { ReactNode } from "react"
import { count } from "../lib/format"

/** Page title row. The heading is the one large element on a page. */
export function PageHeader({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 px-1">
      <div className="min-w-0">
        <h1 className="text-[28px] font-semibold leading-8 tracking-tight text-ui-fg-base">{title}</h1>
        {children && <div className="txt-small mt-1 max-w-[90ch] text-ui-fg-subtle">{children}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  )
}

export function Panel({
  title,
  aside,
  children,
  className,
  flush = false,
}: {
  title?: string
  aside?: ReactNode
  children: ReactNode
  className?: string
  flush?: boolean
}) {
  return (
    <Container className={clx("min-w-0 overflow-hidden p-0", className)}>
      {title && (
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b border-ui-border-base px-4 py-2">
          <Heading level="h2" className="txt-compact-medium-plus">
            {title}
          </Heading>
          {aside && <div className="txt-compact-small text-ui-fg-subtle">{aside}</div>}
        </div>
      )}
      <div className={flush ? undefined : "px-4 py-3"}>{children}</div>
    </Container>
  )
}

export interface SegmentOption<T extends string> {
  value: T
  label: string
  count?: number
}

/** Button group used for tabs and filters. Each option is a real button, so Tab and Enter work. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: T
  options: Array<SegmentOption<T>>
  onChange: (value: T) => void
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1">
      {options.map((o) => {
        const active = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(o.value)}
            className={clx(
              "txt-compact-small-plus inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 outline-none transition-fg focus-visible:shadow-borders-focus",
              active
                ? "bg-ui-bg-base text-ui-fg-base shadow-borders-base"
                : "text-ui-fg-subtle hover:bg-ui-bg-base-hover hover:text-ui-fg-base active:bg-ui-bg-base-pressed"
            )}
          >
            {o.label}
            {o.count !== undefined && (
              <span className={clx("tabular-nums", active ? "text-ui-fg-subtle" : "text-ui-fg-muted")}>{count(o.count)}</span>
            )}
          </button>
        )
      })}
    </div>
  )
}

export function SearchBox({
  value,
  onChange,
  label,
}: {
  value: string
  onChange: (value: string) => void
  label: string
}) {
  return (
    <div className="w-full sm:w-72">
      <Input type="search" size="small" aria-label={label} placeholder={label} value={value} maxLength={120} onChange={(e) => onChange(e.target.value)} />
    </div>
  )
}

export function ErrorNote({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert">
      <Alert variant="error">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span>{message}</span>
          {onRetry && (
            <Button size="small" variant="secondary" onClick={onRetry}>
              Try again
            </Button>
          )}
        </div>
      </Alert>
    </div>
  )
}

export function EmptyNote({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="px-4 py-6">
      <Text size="small" weight="plus" className="text-ui-fg-base">
        {title}
      </Text>
      {children && (
        <Text size="small" className="mt-0.5 max-w-[60ch] text-ui-fg-subtle">
          {children}
        </Text>
      )}
    </div>
  )
}

export function LoadingRows({ rows = 6 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-2 p-4" role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-8 w-full rounded-md" />
      ))}
    </div>
  )
}

export function Pager({
  page,
  limit,
  total,
  onPage,
}: {
  page: number
  limit: number
  total: number
  onPage: (page: number) => void
}) {
  if (total <= limit && page === 1) return null
  const pages = Math.max(1, Math.ceil(total / limit))
  const first = Math.min(total, (page - 1) * limit + 1)
  return (
    <nav aria-label="Pages" className="flex flex-wrap items-center justify-between gap-2 border-t border-ui-border-base px-4 py-2">
      <Text size="small" className="tabular-nums text-ui-fg-subtle">
        {count(first)} to {count(Math.min(total, page * limit))} of {count(total)}
      </Text>
      <div className="flex gap-1">
        <Button size="small" variant="transparent" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          Previous
        </Button>
        <Button size="small" variant="transparent" disabled={page >= pages} onClick={() => onPage(page + 1)}>
          Next
        </Button>
      </div>
    </nav>
  )
}

/** Dense table. Scrolls inside its own panel when the window is narrow. */
export function DataTable({ head, children }: { head: Array<{ label: string; right?: boolean }>; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="txt-compact-small w-full border-collapse text-left">
        <thead>
          <tr className="border-b border-ui-border-base text-ui-fg-subtle">
            {head.map((h) => (
              <th key={h.label} scope="col" className={clx("whitespace-nowrap px-4 py-2 font-medium", h.right && "text-right")}>
                {h.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="[&>tr:last-child]:border-b-0 [&>tr]:border-b [&>tr]:border-ui-border-base">{children}</tbody>
      </table>
    </div>
  )
}

export function Cell({ children, right, className }: { children?: ReactNode; right?: boolean; className?: string }) {
  return (
    <td className={clx("px-4 py-2 align-top text-ui-fg-subtle", right && "text-right tabular-nums", className)}>{children}</td>
  )
}

export const linkClass =
  "rounded-sm text-ui-fg-interactive outline-none hover:text-ui-fg-interactive-hover focus-visible:shadow-borders-focus"
