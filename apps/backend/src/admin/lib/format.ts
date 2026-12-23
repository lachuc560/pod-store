export function money(amount: number | null | undefined, currency = "USD", compact = false): string {
  if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) return "N/A"
  const options: Intl.NumberFormatOptions = { style: "currency", currency: currency || "USD" }
  if (compact) {
    options.notation = "compact"
    options.maximumFractionDigits = 1
    options.minimumFractionDigits = 0
  }
  return new Intl.NumberFormat("en-US", options).format(Number(amount))
}

export const moneyMinor = (minor: number | null | undefined, currency = "USD") =>
  minor === null || minor === undefined ? "N/A" : money(minor / 100, currency)

export const count = (n: number) => n.toLocaleString("en-US")

export function dateTime(value: string | null | undefined): string {
  if (!value) return "-"
  return new Date(value).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })
}

export function shortDate(value: string | null | undefined): string {
  if (!value) return "-"
  return new Date(value).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
}

export function ago(value: string | null | undefined): string {
  if (!value) return "-"
  const minutes = Math.max(0, Math.round((Date.now() - new Date(value).getTime()) / 60_000))
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${hours} h ago`
  return `${Math.round(hours / 24)} days ago`
}

type Tone = "green" | "red" | "orange" | "blue" | "grey"

/** One place that turns stored fulfilment states into words and a colour. */
const FULFILMENT_STATUS: Record<string, [string, Tone]> = {
  new: ["New", "blue"],
  scheduled: ["Scheduled", "blue"],
  pending: ["Pending", "blue"],
  held_for_review: ["Held for review", "orange"],
  submitting: ["Sending", "blue"],
  submitted: ["Sent to supplier", "blue"],
  submit_unknown: ["Send result unknown", "red"],
  exported: ["Exported by hand", "blue"],
  in_production: ["In production", "blue"],
  partially_shipped: ["Partly shipped", "green"],
  shipped: ["Shipped", "green"],
  partially_delivered: ["Partly delivered", "green"],
  delivered: ["Delivered", "green"],
  needs_attention: ["Needs attention", "red"],
  cancel_requested: ["Cancelling", "orange"],
  cancellation_needs_attention: ["Cancellation not finished", "red"],
  failed: ["Failed", "red"],
  cancelled: ["Canceled", "grey"],
}

export function fulfilmentStatus(status: string): { label: string; color: Tone } {
  const known = FULFILMENT_STATUS[status]
  return known
    ? { label: known[0], color: known[1] }
    : { label: status.replace(/_/g, " "), color: "grey" }
}

const ATTENTION_REASONS: Record<string, string> = {
  print_art_missing:
    "The print artwork for at least one line is missing. Add the artwork file for that design, then press Retry.",
  print_file_missing:
    "There is no print file for at least one line, so nothing was sent to a supplier. Check the product's design and template, then press Retry.",
  print_pixel_cap_exceeded: "A print file is larger than the size limit. Check the print size for that product, then press Retry.",
  print_render_timeout: "Building a print file took too long. Press Retry.",
  print_storage_verification_failed: "A print file was not saved correctly. Press Retry.",
  print_upload_ownership_invalid: "A customer photo does not belong to this order. Ask the customer for the photo again.",
  payment_incomplete: "The payment is not complete, so nothing was sent to a supplier.",
  payment_not_eligible: "The payment is not captured yet, so nothing was sent to a supplier.",
  partial_cancellation: "Only part of this order was canceled at the suppliers.",
  blocking_fulfilment_issue: "A supplier request failed. See the request below for the reason.",
  manual_review_required: "A line needs your approval before it goes to the supplier.",
}

const REQUEST_WAITING = new Set(["pending", "scheduled", "held_for_review"])
const REQUEST_SENT = new Set(["shipped", "delivered"])

/** True once every parcel has left, whatever the order status says (a dispute keeps it on "needs attention"). */
export function allRequestsShipped(requests: Array<{ status: string }>): boolean {
  const live = requests.filter((r) => r.status !== "cancelled")
  return live.length > 0 && live.every((r) => REQUEST_SENT.has(r.status))
}

/** Approving only sends something to a supplier while a request is still waiting. */
export function approvalWording(requests: Array<{ status: string }>): {
  button: string
  title: string
  description: string
} {
  if (requests.length === 0 || requests.some((r) => REQUEST_WAITING.has(r.status))) {
    return {
      button: "Approve for production",
      title: "Approved",
      description: "The order goes to the supplier next.",
    }
  }
  return {
    button: "Mark as reviewed",
    title: "Marked as reviewed",
    description: "Nothing new was sent to the supplier.",
  }
}

export function attentionReason(reason: string | null | undefined): string | null {
  if (!reason) return null
  return reason
    .split("; ")
    .map((part) => ATTENTION_REASONS[part.trim()] ?? part)
    .join(" ")
}
