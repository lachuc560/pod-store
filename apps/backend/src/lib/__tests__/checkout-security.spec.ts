import {
  buildOrderConfirmationViewModel,
  computeConfigFingerprint,
  renderOrderConfirmationEmailHtml,
  type OrderConfirmationData,
  type PersonaliserConfig,
} from "@pod-store/personalizer"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import net from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it, vi } from "vitest"
import {
  createRateLimitMiddleware,
  evaluateRateLimit,
  MemoryRateLimitStore,
} from "../../api/rate-limit"
import MailNotificationProviderService from "../../modules/notification-mail/service"
import { sendViaSmtp } from "../../modules/notification-mail/smtp-client"
import { POD_MODULE } from "../../modules/pod"
import { validateCartLinesForCompletion } from "../../workflows/hooks/validate-personalisation"
import { containsRawCardFields, validateContactAddressInput } from "../checkout-helpers"
import { hashRequestPayload, runWithIdempotency } from "../idempotency"
import { resolvePersonaliserConfig } from "../personalizer-config"

describe("shared rate-limit middleware", () => {
  it("allows up to max requests and returns 429 with Retry-After afterwards", async () => {
    const store = new MemoryRateLimitStore()
    const policy = { bucket: "tracking", windowMs: 60_000, max: 3 }

    expect((await evaluateRateLimit(store, policy, "10.0.0.1", 1000)).allowed).toBe(true)
    expect((await evaluateRateLimit(store, policy, "10.0.0.1", 2000)).allowed).toBe(true)
    expect((await evaluateRateLimit(store, policy, "10.0.0.1", 3000)).allowed).toBe(true)
    const blocked = await evaluateRateLimit(store, policy, "10.0.0.1", 4000)
    expect(blocked.allowed).toBe(false)
    expect(blocked.remaining).toBe(0)
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0)

    // Middleware sets headers and returns 429
    const mw = createRateLimitMiddleware({ bucket: "newsletter", windowMs: 60_000, max: 1 }, store)
    const headers: Record<string, string> = {}
    let statusCode = 200
    let body: unknown = null
    let nextCount = 0

    const req = {
      headers: { "x-forwarded-for": "203.0.113.5" },
      socket: { remoteAddress: "127.0.0.1" },
    } as unknown as Parameters<typeof mw>[0]
    const res = {
      setHeader(k: string, v: string) {
        headers[k] = v
      },
      status(code: number) {
        statusCode = code
        return this
      },
      json(payload: unknown) {
        body = payload
      },
    } as unknown as Parameters<typeof mw>[1]

    await mw(req, res, () => {
      nextCount += 1
    })
    expect(nextCount).toBe(1)

    await mw(req, res, () => {
      nextCount += 1
    })
    expect(nextCount).toBe(1)
    expect(statusCode).toBe(429)
    expect(headers["Retry-After"]).toBeTruthy()
    expect((body as { error?: string })?.error).toMatch(/too many requests/i)
  })
})

describe("idempotency keys for payment session and cart completion", () => {
  it("returns the first result on repeated calls and rejects mismatched payloads with 409", async () => {
    const db = new Map<string, Record<string, unknown>>()
    const podService = {
      async listPodIdempotencyKeys(filter: { composite_key?: string }) {
        return filter.composite_key && db.has(filter.composite_key)
          ? [db.get(filter.composite_key)]
          : []
      },
      async createPodIdempotencyKeys(row: { composite_key: string } & Record<string, unknown>) {
        db.set(row.composite_key, row)
        return row
      },
    }
    const container = {
      resolve(key: string) {
        if (key === POD_MODULE) return podService
        throw new Error(`Unexpected resolve ${key}`)
      },
    }

    const execute = vi.fn(async () => ({
      statusCode: 200,
      body: { order_id: "order_first_001" },
    }))

    const hashA = hashRequestPayload({ cart_id: "cart_1234567890", provider_id: "pp_manual-test_dev" })
    const first = await runWithIdempotency(container, {
      scope: "checkout-complete",
      key: "idem-key-1",
      requestHash: hashA,
      execute,
    })
    expect(first.replayed).toBe(false)
    expect(first.body).toEqual({ order_id: "order_first_001" })
    expect(execute).toHaveBeenCalledTimes(1)

    const second = await runWithIdempotency(container, {
      scope: "checkout-complete",
      key: "idem-key-1",
      requestHash: hashA,
      execute,
    })
    expect(second.replayed).toBe(true)
    expect(second.body).toEqual({ order_id: "order_first_001" })
    expect(execute).toHaveBeenCalledTimes(1)

    const conflict = await runWithIdempotency(container, {
      scope: "checkout-complete",
      key: "idem-key-1",
      requestHash: hashRequestPayload({ cart_id: "cart_other_999999", provider_id: "pp_manual-test_dev" }),
      execute,
    })
    expect(conflict.conflict).toBe(true)
    expect(conflict.statusCode).toBe(409)
  })
})

describe("checkout input validation and card-data guard", () => {
  it("detects raw card fields anywhere in a payload", () => {
    expect(containsRawCardFields({ cart_id: "cart_1", card_number: "4242" })).toBe(true)
    expect(containsRawCardFields({ nested: { cvc: "123" } })).toBe(true)
    expect(containsRawCardFields({ cart_id: "cart_1", provider_id: "pp_manual-test_dev" })).toBe(false)
  })

  it("validates US address fields and postal codes and ignores tampered total fields", () => {
    const invalid = validateContactAddressInput({
      email: "bad-email",
      shipping_address: {
        first_name: "",
        last_name: "Smith",
        address_1: "123 Oak St",
        city: "Austin",
        province: "ZZ",
        postal_code: "ABCDE",
      },
    })
    expect(invalid.valid).toBe(false)
    expect(invalid.errors.email).toBeTruthy()
    expect(invalid.errors.first_name).toBeTruthy()
    expect(invalid.errors.province).toBeTruthy()
    expect(invalid.errors.postal_code).toBeTruthy()

    const valid = validateContactAddressInput({
      email: "Shopper@Example.com",
      marketing_consent: false,
      total: 0.01,
      shipping_total: 0,
      shipping_address: {
        first_name: "Jamie",
        last_name: "Rivera",
        address_1: "742 Evergreen Ter",
        city: "Austin",
        province: "TX",
        postal_code: "78701",
      },
    })
    expect(valid.valid).toBe(true)
    expect(valid.normalized?.email).toBe("shopper@example.com")
    expect(valid.normalized?.shipping_address.province).toBe("us-tx")
    expect("total" in (valid.normalized || {})).toBe(false)
  })
})

describe("personalization re-validation at cart completion", () => {
  const config: PersonaliserConfig = {
    version: 1,
    stage: { image: "", ratio: 1, area: { x: 0, y: 0, w: 100, h: 100 } },
    fields: [
      {
        id: "name",
        type: "text",
        label: "Family name",
        required: true,
        max: 24,
        layer: { x: 50, y: 50, size: 7, align: "middle", color: "#111827", maxWidth: 45 },
      },
    ],
  }
  const resolvedConfig = resolvePersonaliserConfig(config, null, "ornament", 1)!
  const fingerprint = computeConfigFingerprint(resolvedConfig)

  function buildContainer(snapshotId: string, canonicalAnswers: Record<string, unknown>) {
    const query = {
      async graph() {
        return {
          data: [
            {
              id: "variant_orn_1",
              options: [{ value: "Circle", option: { title: "Shape" } }],
              product: {
                id: "prod_orn_1",
                handle: "wreath-ornament",
                pod_template: {
                  id: "tpl_1",
                  handle: "ornament",
                  version: 1,
                  personaliser_config: config,
                },
                pod_design: {
                  id: "des_1",
                  uid: "orn-1",
                  overrides: null,
                },
              },
            },
          ],
        }
      },
    }
    const podService = {
      async listPersonalisationSnapshots(filter: { id?: string }) {
        if (filter.id !== snapshotId) return []
        return [
          {
            id: snapshotId,
            variant_id: "variant_orn_1",
            config_fingerprint: fingerprint,
            template_handle: "ornament",
            template_version: 1,
            canonical_answers: canonicalAnswers,
            low_resolution: false,
          },
        ]
      },
    }
    return {
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.QUERY) return query
        if (key === POD_MODULE) return podService
        throw new Error(`Unexpected key ${key}`)
      },
    }
  }

  it("passes when personalized line has valid metadata and matching _snapshot", async () => {
    const container = buildContainer("podsnap_001", { name: "The Millers" })
    await expect(
      validateCartLinesForCompletion(container, {
        id: "cart_01234567890",
        shipping_address: { country_code: "us" },
        items: [
          {
            id: "item_1",
            variant_id: "variant_orn_1",
            quantity: 1,
            metadata: {
              _template: "ornament@1",
              _config: fingerprint,
              _data: { name: "The Millers" },
              _snapshot: "podsnap_001",
            },
          },
        ],
      })
    ).resolves.toBeUndefined()
  })

  it("refuses completion when _snapshot is missing or _data was tampered", async () => {
    const container = buildContainer("podsnap_001", { name: "The Millers" })

    await expect(
      validateCartLinesForCompletion(container, {
        id: "cart_01234567890",
        items: [
          {
            id: "item_1",
            variant_id: "variant_orn_1",
            quantity: 1,
            metadata: {
              _template: "ornament@1",
              _config: fingerprint,
              _data: { name: "Tampered Name" },
              _snapshot: "podsnap_001",
            },
          },
        ],
      })
    ).rejects.toThrow(/snapshot/i)

    await expect(
      validateCartLinesForCompletion(container, {
        id: "cart_01234567890",
        items: [
          {
            id: "item_1",
            variant_id: "variant_orn_1",
            quantity: 1,
            metadata: null,
          },
        ],
      })
    ).rejects.toThrow(/required/i)
  })
})

describe("order confirmation template, mail file logger, and SMTP adapter", () => {
  const sampleOrder: OrderConfirmationData = {
    order_id: "order_test_001",
    order_number: "1042",
    placed_at: "2026-12-03T01:00:00Z",
    email: "buyer@example.com",
    store_name: "POD Store",
    store_url: "http://localhost:58000",
    currency: "USD",
    subtotal: 49.95,
    discount_total: 0,
    discount_codes: [],
    shipping_total: 5.95,
    tax_total: 3.25,
    tax_placeholder: true,
    total: 59.15,
    shipping_address: {
      first_name: "Jamie",
      last_name: "Rivera",
      address_1: "742 Evergreen Ter",
      city: "Austin",
      province: "TX",
      postal_code: "78701",
      country_code: "US",
    },
    delivery: {
      method_name: "Standard US Shipping",
      estimate_label: "Estimated arrival Dec 10 - Dec 15",
      placeholder: true,
    },
    payment_method_label: "Test payment (manual-test)",
    items: [
      {
        id: "li_1",
        title: "Family Wreath Ceramic Ornament",
        variant_title: "Circle",
        quantity: 1,
        unit_price: 19.95,
        line_total: 19.95,
        is_personalised: true,
        answers: [{ fieldId: "name", label: "Family name", value: "The Millers" }],
        preview_svg: '<svg viewBox="0 0 100 100"><text x="50" y="50">The Millers</text></svg>',
        snapshot_id: "podsnap_001",
      },
    ],
    returns_statement: {
      text: "30-day reprint or refund if anything arrives damaged or misprinted.",
      placeholder: true,
    },
  }

  it("renders confirmation view model and HTML email with personalized preview and writes to mail dir", async () => {
    const vm = buildOrderConfirmationViewModel(sampleOrder)
    expect(vm.order_number_label).toBe("#1042")
    expect(vm.total_rows.find((r) => r.id === "total")?.value).toBe("$59.15")

    const html = renderOrderConfirmationEmailHtml(sampleOrder)
    expect(html).toContain("#1042")
    expect(html).toContain("The Millers")
    expect(html).toContain("<svg")

    const dir = mkdtempSync(join(tmpdir(), "pod-mail-test-"))
    try {
      const provider = new MailNotificationProviderService({}, { mailLogDir: dir, smtp: null })
      const res = await provider.send({
        to: sampleOrder.email,
        channel: "email",
        template: "order-placed",
        data: {
          order_id: sampleOrder.order_id,
          order_number: sampleOrder.order_number,
          order: sampleOrder,
        },
      })
      expect(res.id).toContain(dir)
      const files = readdirSync(dir).filter((f) => f.endsWith(".html"))
      expect(files.length).toBe(1)
      const written = readFileSync(join(dir, files[0]), "utf8")
      expect(written).toContain("#1042")
      expect(written).toContain("<svg")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("delivers mail through the SMTP adapter when configured", async () => {
    const receivedCommands: string[] = []
    let receivedData = ""

    const server = net.createServer((socket) => {
      let inData = false
      let buf = ""
      socket.write("220 mock-smtp.local ESMTP\r\n")
      socket.on("data", (chunk) => {
        buf += chunk.toString("utf8")
        if (inData) {
          if (buf.includes("\r\n.\r\n")) {
            receivedData += buf
            inData = false
            buf = ""
            socket.write("250 2.0.0 Ok\r\n")
          }
          return
        }
        let idx = buf.indexOf("\r\n")
        while (idx !== -1) {
          const line = buf.slice(0, idx)
          buf = buf.slice(idx + 2)
          receivedCommands.push(line)
          if (line.startsWith("EHLO")) socket.write("250-mock-smtp.local\r\n250 OK\r\n")
          else if (line.startsWith("MAIL FROM")) socket.write("250 OK\r\n")
          else if (line.startsWith("RCPT TO")) socket.write("250 OK\r\n")
          else if (line === "DATA") {
            inData = true
            socket.write("354 End data with <CR><LF>.<CR><LF>\r\n")
            break
          } else if (line === "QUIT") {
            socket.write("221 Bye\r\n")
            socket.end()
          }
          idx = buf.indexOf("\r\n")
        }
      })
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const addr = server.address() as net.AddressInfo

    try {
      const sent = await sendViaSmtp(
        {
          host: "127.0.0.1",
          port: addr.port,
          secure: false,
          from: "orders@podstore.local",
        },
        {
          to: "buyer@example.com",
          subject: "Order #1042 confirmed",
          html: "<html><body>Order #1042</body></html>",
        }
      )
      expect(sent.messageId).toContain("@127.0.0.1")
      expect(receivedCommands.some((c) => c.startsWith("RCPT TO:<buyer@example.com>"))).toBe(true)
      expect(receivedData).toContain("Order #1042")
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
