import {
  type OrderConfirmationData,
  type PersonaliserConfig,
  renderOrderConfirmationEmailHtml,
} from "@pod-store/personalizer"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import net from "node:net"
import tls from "node:tls"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { describe, expect, it, vi } from "vitest"
import { renderShipmentEmailHtml } from "../../modules/fulfil/shipped-email"
import {
  buildMimeMessage,
  extractAddress,
  htmlToText,
  inlineImagesAsDataUris,
  pickExtraHeaders,
} from "../../modules/notification-mail/message"
import MailNotificationProviderService from "../../modules/notification-mail/service"
import { sendViaSmtp } from "../../modules/notification-mail/smtp-client"
import { renderReviewInviteEmailHtml } from "../../modules/reviews/invite-email"
import { buildPasswordResetEmailHtml } from "../../subscribers/customer-password-reset"
import { renderCartReminderEmailHtml } from "../cart-reminder"
import { renderPreviewImage } from "../emails/preview-image"
import { renderSupportAckEmailHtml } from "../emails/support-ack"
import { marketingMailBlockedReason, sendMarketingEmail } from "../marketing-mail"
import { renderWelcomeEmailHtml } from "../newsletter"
import { renderOrderCancellationEmailHtml } from "../order-cancellation-email"
import { resolveStoreUrl } from "../store-url"

const STORE = "https://shop.example.com"
const DATA_DIR = resolve(__dirname, "../../../../../data")
const UNSUB = `${STORE}/unsubscribe?token=v1.podsub_example.1900000000.${"a".repeat(64)}`
const ADDRESS = { text: "Example Gifts LLC, 1 Test Street, Austin, TX 78701", placeholder: false }

const ITEMS: OrderConfirmationData["items"] = [
  {
    id: "li_1",
    title: "Family Name Wreath Ceramic Ornament",
    variant_title: "3 in",
    quantity: 2,
    unit_price: 12.3,
    line_total: 24.6,
    is_personalised: true,
    answers: [
      { fieldId: "name", label: "Family name", value: "The Parkers" },
      { fieldId: "year", label: "Year or short line", value: "Est. 2027" },
    ],
    preview_image_src: "cid:preview-1@pod-store",
    thumbnail: "/img/ornament-wreath.jpg",
  },
  {
    id: "li_2",
    title: "Pine Ridge Trail Club Classic Hoodie With A Rather Long Product Name",
    variant_title: "L / Black",
    quantity: 1,
    unit_price: 1148.5,
    line_total: 1148.5,
    is_personalised: false,
    answers: [],
    thumbnail: "/img/hoodie-ridge.jpg",
  },
]

const ORDER: OrderConfirmationData = {
  order_id: "order_test",
  order_number: "1042",
  placed_at: "2026-12-04T06:30:00Z",
  email: "a-fairly-long-address-for-wrapping@example.com",
  store_name: "POD Store",
  store_url: STORE,
  currency: "USD",
  subtotal: 1173.1,
  discount_total: 10,
  discount_codes: ["WELCOME10"],
  shipping_total: 5.95,
  tax_total: 2.46,
  total: 1171.51,
  shipping_address: {
    first_name: "Jamie",
    last_name: "Rivera",
    address_1: "742 Evergreen Terrace",
    city: "Austin",
    province: "us-tx",
    postal_code: "78701",
    country_code: "us",
  },
  delivery: { method_name: "Standard US Shipping", estimate_label: "Estimated arrival Dec 10 - Dec 14" },
  payment_method_label: "PayPal",
  cancel_window_minutes: 60,
  items: ITEMS,
  returns_statement: { text: "30-day reprint or refund if anything arrives damaged or misprinted." },
}

const LINES = [
  { title: "Family Name Wreath Ceramic Ornament", variant_title: "3 in", quantity: 2 },
  { title: "Pine Ridge Trail Club Classic Hoodie With A Rather Long Product Name", variant_title: "L / Black", quantity: 1 },
]

const TEMPLATES: Record<string, string> = {
  "order-confirmation": renderOrderConfirmationEmailHtml(ORDER),
  shipped: renderShipmentEmailHtml({
    storeName: "POD Store",
    storefrontUrl: STORE,
    orderNumber: "1042",
    customerEmail: ORDER.email,
    parcelIndex: 1,
    totalParcels: 2,
    carrier: "USPS",
    trackingNumber: "9400100000000000000000",
    trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400100000000000000000",
    shipFromCountry: "US",
    lines: LINES,
    trackAccessToken: "v2.1900000000.abc",
  }),
  cancelled: renderOrderCancellationEmailHtml({
    storeName: "POD Store",
    storefrontUrl: STORE,
    orderNumber: "1042",
    lines: LINES,
  }),
  "password-reset": buildPasswordResetEmailHtml({
    storeName: "POD Store",
    resetUrl: `${STORE}/account/reset-password?token=${"e".repeat(220)}&email=a%40example.com`,
    email: ORDER.email,
  }),
  "review-invite": renderReviewInviteEmailHtml({
    storeName: "POD Store",
    orderNumber: "1042",
    customerEmail: ORDER.email,
    customerName: "Jamie",
    items: LINES.map((l) => ({ productTitle: l.title, reviewUrl: `${STORE}/review?token=abc` })),
  }),
  "support-ack": renderSupportAckEmailHtml({
    storeName: "POD Store",
    ticketNumber: "SUP-ABC123",
    topic: "order_status",
    orderNumber: "1042",
    productTitle: LINES[1].title,
  }),
  welcome: renderWelcomeEmailHtml({
    storeName: "POD Store",
    storeUrl: STORE,
    unsubscribeUrl: UNSUB,
    postalAddress: ADDRESS,
  }),
  "cart-reminder": renderCartReminderEmailHtml({
    storeName: "POD Store",
    storeUrl: STORE,
    cartUrl: `${STORE}/recover-cart?token=abc`,
    unsubscribeUrl: UNSUB,
    postalAddress: ADDRESS,
    linkValidDays: 14,
    items: ITEMS,
    totals: {
      currency: "USD",
      subtotal: 1173.1,
      discount_total: 10,
      promo_codes: ["WELCOME10"],
      shipping_estimate: 0,
      total_estimate: 1163.1,
    },
  }),
}

// Writes the rendered templates for a visual check: MAIL_RENDER_DIR=/some/dir vitest run ...
if (process.env.MAIL_RENDER_DIR) {
  mkdirSync(process.env.MAIL_RENDER_DIR, { recursive: true })
  for (const [name, html] of Object.entries(TEMPLATES)) {
    writeFileSync(
      join(process.env.MAIL_RENDER_DIR, `${name}.html`),
      html.split("cid:preview-1@pod-store").join(
        `data:image/jpeg;base64,${readFileSync(join(DATA_DIR, "img/ornament-wreath.jpg")).toString("base64")}`
      )
    )
    writeFileSync(join(process.env.MAIL_RENDER_DIR, `${name}.txt`), htmlToText(html))
  }
}

describe("every customer email template", () => {
  it.each(Object.entries(TEMPLATES))("%s renders on phones and has no broken links", (_name, html) => {
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1" />')
    const targets = [...html.matchAll(/(?:href|src)="([^"]*)"/g)].map((m) => m[1])
    for (const t of targets) expect(t).toMatch(/^(https:\/\/|cid:)/)
    expect(html).not.toContain("—")
    expect(html).not.toMatch(/undefined|null|NaN|\[object/)
    expect(html).not.toMatch(/\p{Extended_Pictographic}/u)
    expect(html).not.toContain("<select")
  })

  it.each(Object.entries(TEMPLATES))("%s has a readable plain-text part", (_name, html) => {
    const text = htmlToText(html)
    expect(text.length).toBeGreaterThan(80)
    expect(text).not.toMatch(/<[a-z/]/i)
    expect(text).not.toContain("&amp;")
    expect(text).not.toContain("font-size")
  })

  it("marketing templates carry an unsubscribe link and the postal address; order mail does not", () => {
    for (const name of ["welcome", "cart-reminder"]) {
      expect(TEMPLATES[name]).toContain("/unsubscribe?token=")
      expect(TEMPLATES[name]).toContain("1 Test Street")
    }
    expect(TEMPLATES["order-confirmation"]).not.toContain("unsubscribe")
  })

  it("cart reminder shows the items, answers and totals, and no urgency", () => {
    const text = htmlToText(TEMPLATES["cart-reminder"])
    expect(text).toContain("Family name: The Parkers")
    expect(text).toContain("$1,163.10")
    expect(text).toContain("WELCOME10")
    expect(text).not.toMatch(/hurry|last chance|running out|expires soon|only \d+ left/i)
  })

  it("escapes shopper text in the cart reminder", () => {
    const html = renderCartReminderEmailHtml({
      storeName: "POD Store",
      storeUrl: STORE,
      cartUrl: STORE,
      unsubscribeUrl: UNSUB,
      postalAddress: null,
      linkValidDays: 14,
      items: [{ ...ITEMS[0], answers: [{ fieldId: "n", label: "Name", value: "<img src=x>" }] }],
      totals: { currency: "USD", subtotal: 1, discount_total: 0, promo_codes: [], shipping_estimate: null, total_estimate: 1 },
    })
    expect(html).toContain("&lt;img src=x&gt;")
    expect(html).toContain("Postal address not set yet")
  })
})

describe("mail message format", () => {
  it("builds a text and HTML alternative with headers, inline images and encoded subject", () => {
    const raw = buildMimeMessage({
      from: 'Café "Gifts" <orders@shop.example.com>',
      to: "buyer@example.com",
      subject: "Votre cadeau été\r\nBcc: victim@example.com",
      html: "<p>Hello</p>",
      text: "Hello",
      headers: { "List-Unsubscribe": "<https://shop.example.com/u>" },
      inlineImages: [{ cid: "a@b", content_type: "image/png", content_base64: "AAAA" }],
      messageId: "<1@x>",
      date: new Date("2026-12-15T10:00:00Z"),
    })
    expect(raw).toContain("Date: Tue, 15 Dec 2026 10:00:00 +0000")
    expect(raw).toContain("multipart/alternative")
    expect(raw).toContain("multipart/related")
    expect(raw).toContain("Content-Type: text/plain")
    expect(raw).toContain("Content-ID: <a@b>")
    expect(raw).toContain("List-Unsubscribe: <https://shop.example.com/u>")
    expect(raw).not.toMatch(/\r\nBcc:/)
    expect(raw).toMatch(/Subject: =\?UTF-8\?B\?/)
    expect(raw.split("\r\n").every((l) => l.length <= 998)).toBe(true)
    expect(extractAddress("Store <orders@shop.example.com>")).toBe("orders@shop.example.com")
  })

  it("ignores headers a template has no business setting", () => {
    expect(pickExtraHeaders({ Bcc: "x@example.com", "List-Unsubscribe": "<u>\r\nBcc: y" })).toEqual({
      "List-Unsubscribe": "<u> Bcc: y",
    })
  })

  it("writes both files in development and never overwrites one sent in the same millisecond", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pod-mail-"))
    const spy = vi.spyOn(Date, "now").mockReturnValue(1796400000000)
    try {
      const provider = new MailNotificationProviderService({}, { mailLogDir: dir, smtp: null })
      for (const to of ["a@example.com", "b@example.com"]) {
        await provider.send({
          to,
          channel: "email",
          template: "newsletter-welcome",
          data: { subject: "Hi", html: "<p>Hi</p>", headers: { "List-Unsubscribe": "<https://x>" } },
        })
      }
      expect(readdirSync(dir).sort()).toEqual([
        "1796400000000-newsletter-welcome-1.eml",
        "1796400000000-newsletter-welcome-1.html",
        "1796400000000-newsletter-welcome.eml",
        "1796400000000-newsletter-welcome.html",
      ])
      expect(readFileSync(join(dir, "1796400000000-newsletter-welcome.eml"), "utf8")).toContain(
        "List-Unsubscribe: <https://x>"
      )
    } finally {
      spy.mockRestore()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  /** Minimal SMTP server; offers STARTTLS when given a certificate. */
  function mockSmtp(cert?: { key: string; cert: string }) {
    const commands: Array<{ line: string; encrypted: boolean }> = []
    const handle = (socket: net.Socket, encrypted: boolean) => {
      let buf = ""
      let inData = false
      const onData = (c: Buffer) => {
        buf += c.toString("utf8")
        let i = buf.indexOf("\r\n")
        while (i !== -1) {
          const line = buf.slice(0, i)
          buf = buf.slice(i + 2)
          i = buf.indexOf("\r\n")
          if (inData) {
            if (line !== ".") continue
            inData = false
            socket.write("250 queued\r\n")
            continue
          }
          commands.push({ line, encrypted })
          if (line.startsWith("EHLO")) {
            socket.write(cert && !encrypted ? "250-mock\r\n250 STARTTLS\r\n" : "250-mock\r\n250 AUTH PLAIN\r\n")
          } else if (line === "STARTTLS" && cert) {
            socket.off("data", onData)
            socket.write("220 go\r\n")
            const secured = new tls.TLSSocket(socket, {
              isServer: true,
              secureContext: tls.createSecureContext(cert),
            })
            secured.on("error", () => {})
            handle(secured, true)
            return
          } else if (line.startsWith("AUTH")) socket.write("235 ok\r\n")
          else if (line === "DATA") {
            inData = true
            socket.write("354 go\r\n")
          } else if (line === "QUIT") socket.end("221 bye\r\n")
          else socket.write("250 ok\r\n")
        }
      }
      socket.on("data", onData)
      socket.on("error", () => {})
    }
    const server = net.createServer((socket) => {
      socket.write("220 mock ESMTP\r\n")
      handle(socket, false)
    })
    return { server, commands }
  }

  async function withServer(server: net.Server, run: (port: number) => Promise<void>) {
    await new Promise<void>((r) => server.listen(0, () => r()))
    try {
      await run((server.address() as net.AddressInfo).port)
    } finally {
      server.close()
    }
  }

  const mail = { to: "b@example.com", subject: "x", html: "<p>x</p>" }

  it("does not send a password in clear text to a server without TLS", async () => {
    const { server, commands } = mockSmtp()
    await withServer(server, async (port) => {
      await expect(
        // 0.0.0.0 reaches this machine but is not on the loopback allow-list.
        sendViaSmtp({ host: "0.0.0.0", port, from: "a@example.com", user: "u", pass: "p" }, mail)
      ).rejects.toThrow(/clear text/)
    })
    expect(commands.some((c) => c.line.startsWith("EHLO"))).toBe(true)
    expect(commands.some((c) => c.line.startsWith("AUTH") || c.line.startsWith("MAIL"))).toBe(false)
  })

  it("switches to TLS on port-587 style servers before the password and the message", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pod-cert-"))
    try {
      execFileSync(
        "openssl",
        ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=localhost",
          "-addext", "subjectAltName=DNS:localhost", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem")],
        { stdio: "ignore" }
      )
      const key = readFileSync(join(dir, "k.pem"), "utf8")
      const cert = readFileSync(join(dir, "c.pem"), "utf8")
      const { server, commands } = mockSmtp({ key, cert })
      await withServer(server, async (port) => {
        await sendViaSmtp(
          { host: "localhost", port, from: "Shop <a@example.com>", user: "u", pass: "p", ca: cert },
          mail
        )
      })
      const sensitive = commands.filter((c) => /^(AUTH|MAIL|RCPT)/.test(c.line))
      expect(sensitive.map((c) => c.encrypted)).toEqual([true, true, true])
      expect(sensitive[1].line).toBe("MAIL FROM:<a@example.com>")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("marketing gate and store links", () => {
  it("refuses marketing mail in production while the postal address is missing or a placeholder", async () => {
    const prod = { NODE_ENV: "production" }
    expect(marketingMailBlockedReason({ postalAddress: null }, prod)).toContain("missing")
    expect(
      marketingMailBlockedReason({ postalAddress: { text: "x", placeholder: true } }, prod)
    ).toContain("placeholder")
    expect(marketingMailBlockedReason({ postalAddress: ADDRESS }, prod)).toBeNull()
    expect(marketingMailBlockedReason({ postalAddress: null }, { NODE_ENV: "development" })).toBeNull()

    const create = vi.fn()
    vi.stubEnv("NODE_ENV", "production")
    try {
      await expect(
        sendMarketingEmail({ resolve: () => ({ createNotifications: create }) } as never, {
          to: "a@example.com",
          template: "t",
          subject: "s",
          html: "<p></p>",
          links: { pageUrl: "https://x", oneClickUrl: "https://x" },
          settings: { postalAddress: { text: "x", placeholder: true } },
        })
      ).rejects.toThrow(/refused/)
      expect(create).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it("accepts STORE_URL alone and never falls back to localhost in production", () => {
    expect(resolveStoreUrl({ NODE_ENV: "production", STORE_URL: "https://s.example.com/" })).toBe(
      "https://s.example.com"
    )
    expect(() => resolveStoreUrl({ NODE_ENV: "production" })).toThrow()
  })
})

describe("preview image", () => {
  it("draws the shopper's text on the product picture and falls back when it cannot", async () => {
    const template = JSON.parse(readFileSync(join(DATA_DIR, "templates/ornament.json"), "utf8")) as {
      personaliser_config?: PersonaliserConfig
      personaliser?: PersonaliserConfig
    }
    const config = (template.personaliser_config || template.personaliser) as PersonaliserConfig
    const base = { cid: "c", config, dataDir: DATA_DIR, baseImage: "/img/ornament-wreath.jpg" }
    const text = config.fields.find((f) => f.type === "text")
    const a = await renderPreviewImage({ ...base, answers: { [text!.id]: "The Parkers" } })
    const b = await renderPreviewImage({ ...base, answers: { [text!.id]: "Someone Else" } })
    expect(a?.content_type).toBe("image/jpeg")
    expect(a?.content_base64).not.toBe(b?.content_base64)
    expect(Buffer.from(a!.content_base64, "base64").length).toBeLessThan(60_000)
    expect(inlineImagesAsDataUris('<img src="cid:c">', [a!])).toContain("data:image/jpeg")
    expect(
      await renderPreviewImage({ ...base, config: { ...config, fields: "x" } as never, answers: {} })
    ).toBeNull()
  })
})
