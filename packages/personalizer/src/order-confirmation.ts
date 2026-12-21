import type { AnswerSummaryItem } from "./types.js"

export interface OrderConfirmationItem {
  id: string
  title: string
  variant_title?: string | null
  quantity: number
  unit_price: number
  line_total: number
  is_personalised: boolean
  answers: AnswerSummaryItem[]
  preview_svg?: string | null
  /**
   * Email only: raster preview (`cid:` or absolute URL). Most mail clients strip inline SVG,
   * so when this is set the email uses it instead of `preview_svg`.
   */
  preview_image_src?: string | null
  thumbnail?: string | null
  snapshot_id?: string | null
}

export interface OrderConfirmationAddress {
  first_name?: string | null
  last_name?: string | null
  address_1?: string | null
  address_2?: string | null
  city?: string | null
  province?: string | null
  postal_code?: string | null
  country_code?: string | null
  phone?: string | null
}

export interface OrderConfirmationDelivery {
  method_name: string
  estimate_label?: string | null
  placeholder?: boolean
}

export interface OrderConfirmationData {
  order_id: string
  order_number: string
  placed_at: string
  email: string
  store_name: string
  store_url: string
  currency: string
  subtotal: number
  discount_total: number
  discount_codes: string[]
  shipping_total: number
  tax_total: number
  tax_placeholder?: boolean
  store_timezone?: string
  total: number
  shipping_address: OrderConfirmationAddress | null
  delivery: OrderConfirmationDelivery | null
  payment_method_label: string
  /** Self-service cancellation window from data/site.json; absent means the email does not mention it. */
  cancel_window_minutes?: number | null
  items: OrderConfirmationItem[]
  returns_statement?: {
    text: string
    placeholder?: boolean
  } | null
}

export interface OrderConfirmationTotalRow {
  id: "subtotal" | "discount" | "shipping" | "tax" | "total"
  label: string
  value: string
  note?: string
  emphasis?: boolean
}

export interface OrderConfirmationViewModel {
  subject: string
  heading: string
  subheading: string
  order_number_label: string
  placed_date_label: string
  tracking_url: string
  address_lines: string[]
  total_rows: OrderConfirmationTotalRow[]
  items: Array<
    OrderConfirmationItem & {
      unit_price_formatted: string
      line_total_formatted: string
    }
  >
}

export function escapeHtml(input: string): string {
  return String(input)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

export function formatMoney(amount: number, currency = "USD"): string {
  const safeAmount = Number.isFinite(amount) ? amount : 0
  const code = (currency || "USD").toUpperCase()
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: code,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(safeAmount)
  } catch {
    return `$${safeAmount.toFixed(2)}`
  }
}

export const DEFAULT_STORE_TIMEZONE = "America/Chicago"

export function formatOrderDate(
  iso: string,
  timeZone: string = DEFAULT_STORE_TIMEZONE
): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const resolvedTz =
    typeof timeZone === "string" && timeZone.trim() ? timeZone.trim() : DEFAULT_STORE_TIMEZONE
  try {
    return new Intl.DateTimeFormat("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: resolvedTz,
    }).format(d)
  } catch {
    return new Intl.DateTimeFormat("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: DEFAULT_STORE_TIMEZONE,
    }).format(d)
  }
}

export function formatAddressLines(addr: OrderConfirmationAddress | null): string[] {
  if (!addr) return []
  const lines: string[] = []
  const fullName = [addr.first_name, addr.last_name].filter(Boolean).join(" ").trim()
  if (fullName) lines.push(fullName)
  if (addr.address_1) lines.push(addr.address_1)
  if (addr.address_2) lines.push(addr.address_2)
  const rawProvince = (addr.province || "").trim()
  const displayProvince = rawProvince.toLowerCase().startsWith("us-")
    ? rawProvince.slice(3).toUpperCase()
    : rawProvince
  const cityStateZip = [
    addr.city,
    [displayProvince, addr.postal_code].filter(Boolean).join(" ").trim(),
  ]
    .filter(Boolean)
    .join(", ")
  if (cityStateZip) lines.push(cityStateZip)
  if (addr.country_code) lines.push(addr.country_code.toUpperCase())
  if (addr.phone) lines.push(addr.phone)
  return lines
}

export function buildOrderConfirmationViewModel(
  data: OrderConfirmationData
): OrderConfirmationViewModel {
  const currency = (data.currency || "USD").toUpperCase()
  const orderNumberLabel = data.order_number.startsWith("#")
    ? data.order_number
    : `#${data.order_number}`
  const placedDateLabel = formatOrderDate(data.placed_at, data.store_timezone)
  const baseUrl = (data.store_url || "http://localhost:58000").replace(/\/+$/, "")
  const trackingUrl = `${baseUrl}/track-order?order=${encodeURIComponent(
    data.order_number.replace(/^#/, "")
  )}`

  const totalRows: OrderConfirmationTotalRow[] = [
    {
      id: "subtotal",
      label: "Subtotal",
      value: formatMoney(data.subtotal, currency),
    },
  ]

  if (data.discount_total > 0) {
    const codeSuffix =
      data.discount_codes.length > 0 ? ` (${data.discount_codes.join(", ")})` : ""
    totalRows.push({
      id: "discount",
      label: `Discount${codeSuffix}`,
      value: `-${formatMoney(data.discount_total, currency)}`,
    })
  }

  totalRows.push({
    id: "shipping",
    label: data.delivery?.method_name
      ? `Shipping (${data.delivery.method_name})`
      : "Shipping",
    value:
      data.shipping_total <= 0 ? "Free" : formatMoney(data.shipping_total, currency),
  })

  totalRows.push({
    id: "tax",
    label: "Estimated tax",
    value: formatMoney(data.tax_total, currency),
  })

  totalRows.push({
    id: "total",
    label: "Total",
    value: formatMoney(data.total, currency),
    emphasis: true,
  })

  return {
    subject: `Order ${orderNumberLabel} confirmed - ${data.store_name}`,
    heading: `Thank you for your order`,
    subheading: `We have received order ${orderNumberLabel} and sent a confirmation to ${data.email}.`,
    order_number_label: orderNumberLabel,
    placed_date_label: placedDateLabel,
    tracking_url: trackingUrl,
    address_lines: formatAddressLines(data.shipping_address),
    total_rows: totalRows,
    items: data.items.map((item) => ({
      ...item,
      unit_price_formatted: formatMoney(item.unit_price, currency),
      line_total_formatted: formatMoney(item.line_total, currency),
    })),
  }
}

function sanitizeInlineSvg(svg: string): string {
  const trimmed = svg.trim()
  if (!trimmed.startsWith("<svg") || !trimmed.endsWith("</svg>")) return ""
  // Strip any script tags defensively before embedding in HTML email
  return trimmed.replace(/<script[\s\S]*?<\/script>/gi, "")
}

export function renderOrderConfirmationEmailHtml(data: OrderConfirmationData): string {
  const vm = buildOrderConfirmationViewModel(data)
  const storeName = escapeHtml(data.store_name || "POD Store")

  const absoluteImage = (src: string): string => {
    if (/^(https?:|cid:|data:image\/)/i.test(src)) return src
    const base = (data.store_url || "").replace(/\/+$/, "")
    return `${base}/${src.replace(/^\/+/, "")}`
  }

  const itemRowsHtml = vm.items
    .map((item) => {
      const safeSvg =
        !item.preview_image_src && item.preview_svg ? sanitizeInlineSvg(item.preview_svg) : ""
      const imageSrc = item.preview_image_src || item.thumbnail || ""
      const previewMarkup = safeSvg
        ? `<div class="item-preview" aria-label="${escapeHtml(
            `${item.title} personalized preview`
          )}">${safeSvg}</div>`
        : imageSrc
          ? `<img src="${escapeHtml(absoluteImage(imageSrc))}" alt="${escapeHtml(
              item.title
            )}" width="80" height="80" class="item-thumb" />`
          : ""

      const answersHtml = item.answers
        .map(
          (a) =>
            `<div class="answer-row"><strong>${escapeHtml(a.label)}:</strong> ${escapeHtml(a.value)}</div>`
        )
        .join("")

      return `
      <tr>
        ${previewMarkup ? `<td class="item-cell item-media">${previewMarkup}</td>` : ""}
        <td class="item-cell"${previewMarkup ? "" : ' colspan="2"'}>
          <div class="item-title">${escapeHtml(item.title)}</div>
          ${
            item.variant_title
              ? `<div class="item-variant">${escapeHtml(item.variant_title)}</div>`
              : ""
          }
          <div class="item-qty">Qty ${item.quantity} x ${escapeHtml(item.unit_price_formatted)}</div>
          ${answersHtml}
        </td>
        <td class="item-cell item-price">${escapeHtml(item.line_total_formatted)}</td>
      </tr>`
    })
    .join("\n")

  const totalsHtml = vm.total_rows
    .map(
      (row) => `
      <tr class="${row.emphasis ? "total-final" : "total-row"}">
        <td>
          ${escapeHtml(row.label)}
          ${row.note ? `<span class="muted-note">(${escapeHtml(row.note)})</span>` : ""}
        </td>
        <td class="align-right">${escapeHtml(row.value)}</td>
      </tr>`
    )
    .join("\n")

  const addressHtml =
    vm.address_lines.length > 0
      ? vm.address_lines.map((line) => `<div>${escapeHtml(line)}</div>`).join("")
      : "<div>Address on file</div>"

  const deliveryHtml = data.delivery
    ? `<div><strong>${escapeHtml(data.delivery.method_name)}</strong></div>${
        data.delivery.estimate_label
          ? `<div>${escapeHtml(data.delivery.estimate_label)}</div>`
          : ""
      }`
    : "<div>Standard shipping</div>"

  const returnsHtml = data.returns_statement?.text
    ? `<p class="policy-note">${escapeHtml(data.returns_statement.text)}</p>`
    : ""

  const cancelMinutes = Number(data.cancel_window_minutes ?? 0)
  const cancelHtml =
    Number.isFinite(cancelMinutes) && cancelMinutes > 0
      ? `<p class="policy-note">Changed your mind? Use the button above to cancel within ${Math.round(
          cancelMinutes
        )} minutes of ordering, as long as production has not started.</p>`
      : ""

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(vm.subject)}</title>
  <style>
    body { margin: 0; padding: 24px 12px; background-color: #f9fafb; color: #111827; font-family: "DM Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; line-height: 1.5; }
    .container { max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; overflow-wrap: anywhere; overflow: hidden; }
    .header { padding: 24px 28px; border-bottom: 1px solid #e5e7eb; }
    .brand { font-size: 14px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; color: #d81e4a; margin: 0 0 8px 0; }
    .h1 { font-size: 26px; font-weight: 700; margin: 0 0 8px 0; color: #111827; }
    .sub { font-size: 15px; color: #4b5563; margin: 0; }
    .meta-bar { padding: 16px 28px; background: #f9fafb; border-bottom: 1px solid #e5e7eb; font-size: 14px; color: #374151; }
    .section { padding: 24px 28px; border-bottom: 1px solid #e5e7eb; }
    .section-title { font-size: 16px; font-weight: 700; margin: 0 0 14px 0; color: #111827; }
    table { width: 100%; border-collapse: collapse; }
    .item-cell { padding: 14px 0; border-bottom: 1px solid #f3f4f6; }
    .item-cell { vertical-align: top; }
    .item-media { width: 96px; }
    .item-preview svg { width: 80px; height: 80px; display: block; border-radius: 8px; border: 1px solid #e5e7eb; }
    .item-thumb { width: 80px; height: 80px; object-fit: cover; border-radius: 8px; border: 1px solid #e5e7eb; display: block; }
    .item-title { font-size: 15px; font-weight: 600; color: #111827; }
    .item-variant, .item-qty { font-size: 13px; color: #4b5563; margin-top: 2px; }
    .item-price { font-size: 15px; font-weight: 600; color: #111827; white-space: nowrap; text-align: right; padding-left: 12px; }
    .answer-row { font-size: 13px; color: #374151; margin-top: 4px; overflow-wrap: anywhere; }
    .total-row td { padding: 6px 0; font-size: 14px; color: #374151; }
    .total-final td { padding: 12px 0 0 0; border-top: 1px solid #e5e7eb; font-size: 17px; font-weight: 700; color: #111827; }
    .align-right { text-align: right; }
    .muted-note { font-size: 12px; color: #6b7280; margin-left: 4px; }
    .grid-two { display: flex; gap: 24px; flex-wrap: wrap; font-size: 14px; color: #374151; }
    .grid-col { flex: 1; min-width: 200px; }
    .cta-wrap { padding: 24px 28px; }
    .cta-btn { display: inline-block; padding: 12px 20px; background: #d81e4a; color: #ffffff; text-decoration: none; font-weight: 600; font-size: 14px; border-radius: 8px; }
    .policy-note { font-size: 13px; color: #4b5563; margin: 16px 0 0 0; }
    .footer { padding: 18px 28px; background: #f9fafb; font-size: 12px; color: #6b7280; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <p class="brand">${storeName}</p>
      <h1 class="h1">${escapeHtml(vm.heading)}</h1>
      <p class="sub">We have your order ${escapeHtml(vm.order_number_label)} and will email you when it ships.</p>
    </div>
    <div class="meta-bar">
      <strong>Order ${escapeHtml(vm.order_number_label)}</strong> &middot; Placed ${escapeHtml(
        vm.placed_date_label
      )} &middot; Payment: ${escapeHtml(data.payment_method_label)}
    </div>
    <div class="section">
      <h2 class="section-title">Items in your order</h2>
      <table role="presentation">
        <tbody>
          ${itemRowsHtml}
        </tbody>
      </table>
    </div>
    <div class="section">
      <h2 class="section-title">Order totals</h2>
      <table role="presentation">
        <tbody>
          ${totalsHtml}
        </tbody>
      </table>
    </div>
    <div class="section">
      <div class="grid-two">
        <div class="grid-col">
          <h2 class="section-title">Shipping address</h2>
          ${addressHtml}
        </div>
        <div class="grid-col">
          <h2 class="section-title">Delivery method</h2>
          ${deliveryHtml}
        </div>
      </div>
    </div>
    <div class="cta-wrap">
      <a class="cta-btn" href="${escapeHtml(vm.tracking_url)}">Track your order</a>
      ${cancelHtml}
      ${returnsHtml}
    </div>
    <div class="footer">
      Sent by ${storeName}. Keep order number ${escapeHtml(
        vm.order_number_label
      )} and your email address (${escapeHtml(data.email)}) to check status at any time.
    </div>
  </div>
</body>
</html>`
}
