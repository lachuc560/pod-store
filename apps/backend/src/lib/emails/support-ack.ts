import { escapeHtml } from "@pod-store/personalizer"
import { getTopicLabel } from "../../modules/support/service"
import { emailPanel, emailParagraph, renderEmailLayout } from "./layout"

/**
 * Confirms a support request. Never repeats the shopper's own message: the form takes any
 * address, so echoing text would let it relay arbitrary content to strangers.
 */
export function renderSupportAckEmailHtml(input: {
  ticketNumber: string
  topic: string
  orderNumber: string | null
  productTitle: string | null
  storeName: string
}): string {
  const rows: Array<[string, string]> = [
    ["Reference", input.ticketNumber],
    ["Topic", getTopicLabel(input.topic)],
  ]
  if (input.orderNumber) rows.push(["Order", `#${input.orderNumber.replace(/^#/, "")}`])
  if (input.productTitle) rows.push(["Product", input.productTitle])
  return renderEmailLayout({
    storeName: input.storeName,
    title: `Support request ${input.ticketNumber}`,
    heading: "We have your request",
    bodyHtml: [
      emailParagraph(
        "Thanks for getting in touch. Our team will read your message and reply to you at this email address."
      ),
      emailPanel(
        rows.map(([k, v]) => `<strong>${escapeHtml(k)}:</strong> ${escapeHtml(v)}`).join("<br />")
      ),
    ].join(""),
    footerHtml: `Did not send this request? You can ignore this email.<br />Sent by ${escapeHtml(input.storeName)}.`,
  })
}
