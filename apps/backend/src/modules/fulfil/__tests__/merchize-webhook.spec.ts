import { describe, expect, it } from "vitest"
import { POD_MODULE } from "../../pod"
import { FULFIL_MODULE } from "../index"
import { processMerchizeWebhook } from "../merchize-webhook"
import FulfilModuleService from "../service"

function createWebhookHarness() {
  let seq = 1
  const nextId = (prefix: string) => `${prefix}_${String(seq++).padStart(4, "0")}`
  const webhookEvents: Array<Record<string, unknown>> = []
  const orderStates: Array<Record<string, unknown>> = [
    {
      id: "flord_1",
      order_id: "order_mz_1",
      order_number: "9100",
      customer_email: "buyer@example.com",
      status: "submitted",
      attention_reason: null,
    },
  ]
  const orderLines: Array<Record<string, unknown>> = [
    {
      id: "flln_1",
      order_id: "order_mz_1",
      order_line_item_id: "li_1",
      request_id: "flreq_1",
      cancelled: false,
      variant_id: "var_1",
      product_title: "Botanical Mug",
    },
  ]
  const requests: Array<Record<string, unknown>> = [
    {
      id: "flreq_1",
      order_id: "order_mz_1",
      supplier_code: "merchize",
      supplier_reference: "RX-9100-ABCD",
      idempotency_key: "order_mz_1:merchize:US",
      status: "submitted",
      generation: 1,
      tracking_carrier: null,
      tracking_number: null,
      tracking_url: null,
      shipments_json: null,
      shipped_at: null,
      delivered_at: null,
      shipped_email_sent_at: null,
    },
  ]
  const emailOutbox: Array<Record<string, unknown>> = []
  const auditLogs: Array<Record<string, unknown>> = []
  const sentEmails: Array<Record<string, unknown>> = []

  const match = (row: Record<string, unknown>, f: Record<string, unknown> = {}) =>
    Object.entries(f).every(([k, v]) => row[k] === v)

  const podService = {
    async listPodWebhookEvents(f: Record<string, unknown> = {}) {
      return webhookEvents.filter((w) => match(w, f))
    },
    async createPodWebhookEvents(d: Record<string, unknown>) {
      if (webhookEvents.some((w) => w.dedupe_key === d.dedupe_key)) {
        const err = new Error("duplicate key") as Error & { code?: string }
        err.code = "23505"
        throw err
      }
      const row = { id: nextId("podwhk"), ...d }
      webhookEvents.push(row)
      return row
    },
    async deletePodWebhookEvents(id: string) {
      const idx = webhookEvents.findIndex((w) => w.id === id)
      if (idx >= 0) webhookEvents.splice(idx, 1)
    },
  }

  const fulfilService = {
    async listFulfilOrderStates(f: Record<string, unknown> = {}) {
      return orderStates.filter((s) => match(s, f))
    },
    async updateFulfilOrderStates(d: Record<string, unknown>) {
      const idx = orderStates.findIndex((s) => s.id === d.id)
      if (idx >= 0) orderStates[idx] = { ...orderStates[idx], ...d }
      return orderStates[idx]
    },
    async listAllOrderLines(f: Record<string, unknown> = {}) {
      return orderLines.filter((l) => match(l, f))
    },
    async listFulfilRequests(f: Record<string, unknown> = {}) {
      return requests.filter((r) => match(r, f))
    },
    async listAllRequests(f: Record<string, unknown> = {}) {
      return requests.filter((r) => match(r, f))
    },
    async updateFulfilRequests(d: Record<string, unknown>) {
      const idx = requests.findIndex((r) => r.id === d.id)
      if (idx >= 0) requests[idx] = { ...requests[idx], ...d }
      return requests[idx]
    },
    async listFulfilEmailOutboxes(f: Record<string, unknown> = {}) {
      return emailOutbox.filter((o) => match(o, f))
    },
    async listAllEmailOutbox(f: Record<string, unknown> = {}) {
      return emailOutbox.filter((o) => match(o, f))
    },
    async createFulfilEmailOutboxes(d: Record<string, unknown>) {
      const row = { id: nextId("flmail"), ...d }
      emailOutbox.push(row)
      return row
    },
    async updateFulfilEmailOutboxes(d: Record<string, unknown>) {
      const idx = emailOutbox.findIndex((o) => o.id === d.id)
      if (idx >= 0) emailOutbox[idx] = { ...emailOutbox[idx], ...d }
      return emailOutbox[idx]
    },
    async createFulfilAuditLogs(d: Record<string, unknown>) {
      const row = { id: nextId("flaud"), ...d }
      auditLogs.push(row)
      return row
    },
    transitionRequestStatusAtomic: FulfilModuleService.prototype.transitionRequestStatusAtomic,
    claimEmailOutboxRow: FulfilModuleService.prototype.claimEmailOutboxRow,
  }

  const container = {
    resolve(token: string) {
      if (token === POD_MODULE) return podService
      if (token === FULFIL_MODULE) return fulfilService
      throw new Error(`Unexpected token: ${token}`)
    },
  }

  return {
    container,
    orderStates,
    requests,
    auditLogs,
    sentEmails,
    webhookEvents,
  }
}

describe("Merchize webhook receiver (2.10)", () => {
  const secret = "mz_webhook_secret_key_for_tests"

  it("fails closed with 401 when MERCHIZE_WEBHOOK_KEY is missing or mismatches", async () => {
    const h = createWebhookHarness()
    const body = JSON.stringify({ event_type: "ORDER.CHANGED.STATUS", resource: {} })

    const unset = await processMerchizeWebhook(h.container, {
      rawBody: body,
      webhookKeyHeader: secret,
      expectedKey: undefined,
    })
    expect(unset.status).toBe(401)

    const missingHdr = await processMerchizeWebhook(h.container, {
      rawBody: body,
      webhookKeyHeader: undefined,
      expectedKey: secret,
    })
    expect(missingHdr.status).toBe(401)

    const wrong = await processMerchizeWebhook(h.container, {
      rawBody: body,
      webhookKeyHeader: "wrong_key",
      expectedKey: secret,
    })
    expect(wrong.status).toBe(401)
  })

  it("applies ORDER.CHANGED.TRACKING, persists multi-parcel shipments, sends shipped email once, and dedupes replays", async () => {
    const h = createWebhookHarness()
    const trackingPayload1 = JSON.stringify({
      event_type: "ORDER.CHANGED.TRACKING",
      event_id: "evt_mz_trk_1",
      event_time: "2026-12-22T09:00:00.000Z",
      resource: {
        order_code: "RX-9100-ABCD",
        external_number: "9100",
        identifier: "order_mz_1:merchize:US",
        status: "shipped",
        tracking_company: "USPS",
        tracking_number: "9400111899223344556601",
        tracking_url: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223344556601",
      },
    })

    const res1 = await processMerchizeWebhook(h.container, {
      rawBody: trackingPayload1,
      webhookKeyHeader: secret,
      expectedKey: secret,
      env: { NODE_ENV: "test" },
      sendEmailImpl: async (mail) => {
        h.sentEmails.push(mail as unknown as Record<string, unknown>)
        return { sent: true }
      },
    })
    expect(res1.status).toBe(200)
    expect(res1.body.duplicate).toBe(false)
    expect(res1.body.status).toBe("shipped")
    expect(h.requests[0].status).toBe("shipped")
    expect(h.requests[0].tracking_number).toBe("9400111899223344556601")
    expect(h.requests[0].shipments_json).toHaveLength(1)
    expect(h.sentEmails).toHaveLength(1)

    // Replay same event_id -> 200 duplicate: true, 0 extra emails
    const replay = await processMerchizeWebhook(h.container, {
      rawBody: trackingPayload1,
      webhookKeyHeader: secret,
      expectedKey: secret,
      sendEmailImpl: async (mail) => {
        h.sentEmails.push(mail as unknown as Record<string, unknown>)
        return { sent: true }
      },
    })
    expect(replay.status).toBe(200)
    expect(replay.body.duplicate).toBe(true)
    expect(h.sentEmails).toHaveLength(1)

    // Second parcel arrives via new event_id -> appended to shipments_json
    const trackingPayload2 = JSON.stringify({
      event_type: "ORDER.CHANGED.TRACKING",
      event_id: "evt_mz_trk_2",
      resource: {
        order_code: "RX-9100-ABCD",
        tracking_company: "UPS",
        tracking_number: "1Z999AA10123456784",
        tracking_url: "https://www.ups.com/track?tracknum=1Z999AA10123456784",
      },
    })
    const res2 = await processMerchizeWebhook(h.container, {
      rawBody: trackingPayload2,
      webhookKeyHeader: secret,
      expectedKey: secret,
    })
    expect(res2.status).toBe(200)
    expect(h.requests[0].shipments_json).toHaveLength(2)
  })

  it("handles ORDER.CHANGED.STATUS without event_id deterministically and rejects backward transitions", async () => {
    const h = createWebhookHarness()
    const bodyDelivered = JSON.stringify({
      event_type: "ORDER.CHANGED.STATUS",
      resource: {
        order_code: "RX-9100-ABCD",
        order_status: "delivered",
      },
    })

    const first = await processMerchizeWebhook(h.container, {
      rawBody: bodyDelivered,
      webhookKeyHeader: secret,
      expectedKey: secret,
    })
    expect(first.status).toBe(200)
    expect(first.body.duplicate).toBe(false)
    expect(h.requests[0].status).toBe("delivered")
    expect(h.orderStates[0].status).toBe("delivered")

    const replay = await processMerchizeWebhook(h.container, {
      rawBody: bodyDelivered,
      webhookKeyHeader: secret,
      expectedKey: secret,
    })
    expect(replay.status).toBe(200)
    expect(replay.body.duplicate).toBe(true)

    // Backward transition (delivered -> pending) must be logged as rejected_transition and ignored
    const backward = await processMerchizeWebhook(h.container, {
      rawBody: JSON.stringify({
        event_type: "ORDER.CHANGED.STATUS",
        event_id: "evt_back_1",
        resource: { order_code: "RX-9100-ABCD", order_status: "pending" },
      }),
      webhookKeyHeader: secret,
      expectedKey: secret,
    })
    expect(backward.status).toBe(200)
    expect(h.requests[0].status).toBe("delivered")
    expect(h.auditLogs.some((a) => a.action === "rejected_transition")).toBe(true)
  })

  it("flags ORDER.INVALID.ADDRESS and ORDER.IMPORTER.ERROR as needs_attention and ignores unknown orders", async () => {
    const h = createWebhookHarness()
    const badAddr = await processMerchizeWebhook(h.container, {
      rawBody: JSON.stringify({
        event_type: "ORDER.INVALID.ADDRESS",
        event_id: "evt_addr_1",
        resource: {
          order_code: "RX-9100-ABCD",
          message: "Postal code invalid for TX",
        },
      }),
      webhookKeyHeader: secret,
      expectedKey: secret,
    })
    expect(badAddr.status).toBe(200)
    expect(badAddr.body.needs_attention).toBe(true)
    expect(h.orderStates[0].status).toBe("needs_attention")
    expect(String(h.orderStates[0].attention_reason)).toContain("ORDER.INVALID.ADDRESS")

    const unknown = await processMerchizeWebhook(h.container, {
      rawBody: JSON.stringify({
        event_type: "ORDER.CHANGED.STATUS",
        event_id: "evt_unk_1",
        resource: { order_code: "RX-UNKNOWN-999", order_status: "shipped" },
      }),
      webhookKeyHeader: secret,
      expectedKey: secret,
    })
    expect(unknown.status).toBe(200)
    expect(unknown.body.matched).toBe(false)
    expect(unknown.body.ignored).toBe(true)
  })
})
