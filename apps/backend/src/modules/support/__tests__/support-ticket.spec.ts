import { describe, expect, it } from "vitest"
import {
  validateAdminTicketUpdate,
  validateAndNormalizeSupportTicket,
} from "../service"
import { renderSupportAckEmailHtml } from "../../../lib/emails/support-ack"

describe("support ticket validation", () => {
  it("normalizes a valid support ticket with opaque upload ID, submission_key, and idempotency_key", () => {
    const res = validateAndNormalizeSupportTicket(
      {
        topic: "report-design",
        order_number: " #1042 ",
        product_handle: "wreath-ornament",
        product_title: "  Family   Wreath Ornament ",
        email: " Shopper@Example.com ",
        message: "Please review this design for a printing alignment concern.",
        photo_upload_id: "podupl_abc1234567",
        submission_key: "subkey_0123456789abcdef",
      },
      "idem-support-001"
    )
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.data).toEqual({
        topic: "report-design",
        order_number: "#1042",
        product_handle: "wreath-ornament",
        product_title: "Family Wreath Ornament",
        email: "shopper@example.com",
        message: "Please review this design for a printing alignment concern.",
        photo_upload_id: "podupl_abc1234567",
        submission_key: "subkey_0123456789abcdef",
        idempotency_key: "idem-support-001",
      })
    }
  })

  it("rejects invalid topic, invalid email, short message, and URL-based photo fields", () => {
    const bad = validateAndNormalizeSupportTicket({
      topic: "unknown-topic",
      email: "not-an-email",
      message: "too short",
      photo_url: "/api/uploads/upl_abc12345",
    })
    expect(bad.ok).toBe(false)
    if (!bad.ok) {
      expect(bad.field_errors?.topic).toBeTruthy()
      expect(bad.field_errors?.email).toBeTruthy()
      expect(bad.field_errors?.message).toBeTruthy()
      expect(bad.field_errors?.photo_upload_id).toBeTruthy()
    }
  })

  it("validates admin status and reply note updates", () => {
    expect(validateAdminTicketUpdate({ status: "open", reply_note: "Checking with printer." })).toEqual({
      ok: true,
      status: "open",
      reply_note: "Checking with printer.",
    })
    expect(validateAdminTicketUpdate({ status: "invalid" }).ok).toBe(false)
    expect(validateAdminTicketUpdate({}).ok).toBe(false)
  })

  it("escapes HTML and does NOT repeat the shopper message in support confirmation email (Item 22)", () => {
    const html = renderSupportAckEmailHtml({
      ticketNumber: "SUP-ABC123",
      topic: "damaged-item",
      orderNumber: "#1042",
      productTitle: "Mug <script>alert(1)</script>",
      storeName: "Keepsake Goods",
    })
    expect(html).toContain("SUP-ABC123")
    expect(html).not.toContain("<script>")
    expect(html).toContain("&lt;script&gt;")
    expect(html).not.toContain("Your message")
  })
})
