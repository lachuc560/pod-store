import type { INotificationModuleService, MedusaContainer } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { escapeHtml } from "@pod-store/personalizer"
import {
  emailButton,
  emailHeading,
  emailLink,
  emailPanel,
  emailParagraph,
  emailRows,
  renderEmailLayout,
} from "../../lib/emails/layout"

export interface ShipmentEmailLine {
  title: string
  variant_title?: string | null
  quantity: number
}

export interface ShipmentEmailData {
  storeName: string
  storefrontUrl: string
  orderNumber: string
  customerEmail: string
  parcelIndex: number
  totalParcels: number
  carrier: string | null
  trackingNumber: string | null
  trackingUrl: string | null
  shipFromCountry: string
  lines: ShipmentEmailLine[]
  /** Signed order access token, so the emailed track link can show details and cancel. */
  trackAccessToken?: string | null
}

function countryPhrase(code: string): string {
  const clean = code.trim().toUpperCase()
  if (!/^[A-Z]{2}$/.test(clean)) return code
  const name = new Intl.DisplayNames(["en-US"], { type: "region" }).of(clean) || clean
  return ["US", "GB", "NL", "PH", "AE"].includes(clean) ? `the ${name}` : name
}

export function renderShipmentEmailHtml(data: ShipmentEmailData): string {
  const cleanOrderNum = String(data.orderNumber).replace(/^#/, "")
  const trackPageUrl = `${data.storefrontUrl.replace(/\/+$/, "")}/track-order?order=${encodeURIComponent(cleanOrderNum)}${
    data.trackAccessToken ? `&t=${encodeURIComponent(data.trackAccessToken)}` : ""
  }`
  const split = data.totalParcels > 1
  const trackingBlock = data.trackingNumber
    ? `<strong>Carrier:</strong> ${escapeHtml(data.carrier || "See tracking page")}<br /><strong>Tracking number:</strong> ${
        data.trackingUrl
          ? emailLink(data.trackingUrl, data.trackingNumber)
          : escapeHtml(data.trackingNumber)
      }`
    : "Tracking details will appear on your order page shortly."

  return renderEmailLayout({
    storeName: data.storeName,
    title: `Order #${cleanOrderNum} has shipped`,
    heading: split
      ? `Package ${data.parcelIndex} of ${data.totalParcels} is on its way`
      : "Your order is on its way",
    bodyHtml: [
      emailParagraph(
        `${split ? "Part of your" : "Your"} order <strong>#${escapeHtml(cleanOrderNum)}</strong> has shipped from ${escapeHtml(countryPhrase(data.shipFromCountry))}.`
      ),
      split
        ? emailParagraph(
            `Your order is arriving in ${data.totalParcels} separate packages. We will email you when each one ships.`
          )
        : "",
      emailPanel(trackingBlock),
      emailButton(trackPageUrl, "Track your order"),
      emailHeading("Items in this package"),
      emailRows(
        data.lines.map((line) => ({
          left: `${escapeHtml(line.title)}${
            line.variant_title
              ? ` <span style="color:#4b5563;">(${escapeHtml(line.variant_title)})</span>`
              : ""
          }`,
          right: `Qty ${line.quantity}`,
        }))
      ),
    ].join(""),
    footerHtml: `Questions about your shipment? ${emailLink(
      `${data.storefrontUrl.replace(/\/+$/, "")}/support?order=${encodeURIComponent(cleanOrderNum)}`,
      "Contact support"
    )}`,
  })
}

export async function sendShipmentEmail(
  container: Pick<MedusaContainer, "resolve">,
  data: ShipmentEmailData
): Promise<{ sent: boolean }> {
  if (!data.customerEmail) return { sent: false }
  const cleanOrderNum = String(data.orderNumber).replace(/^#/, "")
  const subject =
    data.totalParcels > 1
      ? `Order #${cleanOrderNum} - Package ${data.parcelIndex} of ${data.totalParcels} shipped (${data.storeName})`
      : `Order #${cleanOrderNum} has shipped (${data.storeName})`
  const html = renderShipmentEmailHtml(data)

  const notificationService = container.resolve(Modules.NOTIFICATION) as INotificationModuleService
  await notificationService.createNotifications({
    to: data.customerEmail,
    channel: "email",
    template: "order-shipped",
    data: {
      order_number: `${cleanOrderNum}-parcel-${data.parcelIndex}`,
      subject,
      html,
      parcel_index: data.parcelIndex,
      total_parcels: data.totalParcels,
      tracking_number: data.trackingNumber,
      carrier: data.carrier,
    },
  })
  return { sent: true }
}
