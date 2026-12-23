import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { allRequestsShipped, approvalWording } from "../../../admin/lib/format"
import { buildOrderTrackingPayload } from "../../../lib/order-confirmation-builder"
import { recordPaymentAlert } from "../../../lib/payment-alerts"
import { POD_MODULE } from "../../pod"
import { FULFIL_MODULE } from "../index"
import {
  approveFulfilmentReview,
  recomputeFulfilOrderStatus,
  runOrderFulfilment,
} from "../workflow"

const DATA_DIR = resolve(__dirname, "../../../../../../data")

function makeHarness() {
  const states: Array<Record<string, unknown>> = []
  const lines: Array<Record<string, unknown>> = []
  const requests: Array<Record<string, unknown>> = []
  const audits: Array<Record<string, unknown>> = []
  let seq = 1

  const match = (row: Record<string, unknown>, filter?: Record<string, unknown>) =>
    !filter || Object.entries(filter).every(([k, v]) => row[k] === v)

  const fulfilService = {
    listFulfilOrderStates: async (f?: Record<string, unknown>) =>
      states.filter((r) => match(r, f)),
    createFulfilOrderStates: async (data: Record<string, unknown>) => {
      const row = { id: `fos_${seq++}`, ...data }
      states.push(row)
      return row
    },
    updateFulfilOrderStates: async (data: Record<string, unknown>) => {
      const row = states.find((r) => r.id === data.id)
      if (row) Object.assign(row, data)
      return row
    },
    listAllOrderLines: async (f?: Record<string, unknown>) =>
      lines.filter((r) => match(r, f)),
    createFulfilOrderLines: async (data: Record<string, unknown>) => {
      const row = { id: `fol_${seq++}`, ...data }
      lines.push(row)
      return row
    },
    updateFulfilOrderLines: async (data: Record<string, unknown>) => {
      const row = lines.find((r) => r.id === data.id)
      if (row) Object.assign(row, data)
      return row
    },
    listAllRequests: async (f?: Record<string, unknown>) =>
      requests.filter((r) => match(r, f)),
    listFulfilRequests: async (f?: Record<string, unknown>) =>
      requests.filter((r) => match(r, f)),
    createFulfilRequests: async (data: Record<string, unknown>) => {
      const row = { id: `freq_${seq++}`, ...data }
      requests.push(row)
      return row
    },
    updateFulfilRequests: async (data: Record<string, unknown>) => {
      const row = requests.find((r) => r.id === data.id)
      if (row) Object.assign(row, data)
      return row
    },
    transitionRequestStatusAtomic: async (input: {
      requestId: string
      expectedFromStatuses: string[]
      toStatus: string
      updates?: Record<string, unknown>
    }) => {
      const row = requests.find((r) => r.id === input.requestId)
      if (!row || !input.expectedFromStatuses.includes(String(row.status))) {
        return { transitioned: false, fromStatus: row?.status }
      }
      const fromStatus = String(row.status)
      Object.assign(row, input.updates || {}, { status: input.toStatus })
      return { transitioned: true, fromStatus }
    },
    createFulfilAuditLogs: async (data: Record<string, unknown>) => {
      audits.push({ id: `aud_${seq++}`, ...data })
      return data
    },
    listAllAuditLogs: async () => audits,
    listFulfilSettings: async () => [],
    claimRequestForSubmission: async () => false,
  }

  const tpl = JSON.parse(readFileSync(join(DATA_DIR, "templates/ornament.json"), "utf8")) as {
    handle: string
    version: number
    print_area: Record<string, unknown>
    personaliser_config: { fields: Array<{ id: string; type: string }> } & Record<string, unknown>
  }
  const textField = tpl.personaliser_config.fields.find((f) => f.type === "text")!
  const snapshot = {
    id: "snap_race_1",
    template_handle: tpl.handle,
    template_version: tpl.version,
    resolved_config: { ...tpl.personaliser_config, print_area: tpl.print_area },
    canonical_answers: { [textField.id]: "The Smiths" },
    low_resolution: false,
  }

  const podService = {
    listAllPodSuppliers: async () => [
      {
        id: "podsup_1",
        code: "sample-us",
        name: "Sample US",
        adapter_key: "dry-run",
        mode: "dry-run",
        active: true,
        ship_from_countries: ["US"],
        submissions_paused: false,
      },
    ],
    listAllSupplySourcesForTemplates: async () => [
      {
        id: "podsrc_1",
        template_handle: "ornament",
        variant_key: "Size=3 in",
        supplier_code: "sample-us",
        supplier_sku: "SUS-ORN-3",
        cost_minor: 530,
        currency: "USD",
        production_days_min: 2,
        production_days_max: 4,
        ship_from_country: "US",
        destination_countries: ["US"],
        priority: 1,
        active: true,
        supplier_active: true,
        placeholder: false,
      },
    ],
    listPersonalisationSnapshots: async () => [snapshot],
  }

  const container = {
    resolve(key: string) {
      if (key === FULFIL_MODULE) return fulfilService
      if (key === POD_MODULE) return podService
      throw new Error(`Unexpected resolve key: ${key}`)
    },
  }

  return { container, fulfilService, states, lines, requests, snapshot }
}

function makeOrder(id: string, snapshotId: string) {
  return {
    id,
    display_id: 905,
    email: "buyer@example.com",
    currency_code: "usd",
    status: "pending",
    payment_status: "captured",
    total: 51.9,
    shipping_address: {
      first_name: "Test",
      last_name: "Buyer",
      address_1: "100 Congress Ave",
      city: "Austin",
      province: "us-tx",
      postal_code: "78701",
      country_code: "us",
    },
    items: [
      {
        id: `li_${id}`,
        title: "Family Wreath Ornament",
        variant_id: "var_orn_3",
        quantity: 1,
        unit_price: 44.95,
        subtotal: 44.95,
        metadata: { _template: "ornament@1", _snapshot: snapshotId },
      },
    ],
    payment_collections: [{ id: `pc_${id}`, status: "completed", captured_amount: 51.9 }],
  }
}

describe("payment alert vs concurrent fulfilment scheduling (1.6)", () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "pod-alert-race-"))
  afterAll(() => rmSync(tmpDir, { recursive: true, force: true }))

  const common = {
    dataDir: DATA_DIR,
    devPrintDir: join(tmpDir, "print"),
    dryRunLogDir: tmpDir,
    bypassCancellationWindow: false,
    skipPrivateFileStore: true,
    maxPixelSide: 300,
    baseUrl: "https://shop.test",
    env: { ASSET_SIGNING_SECRET: "x".repeat(40), NODE_ENV: "test", HIGH_VALUE_ORDER_REVIEW_USD: "250" },
    loadVariantInfo: async () => ({
      templateHandle: "ornament",
      variantKey: "Size=3 in",
      printMode: "text-only" as const,
    }),
  }

  it("keeps order in needs_attention and holds request when dispute arrives before or during runOrderFulfilment", async () => {
    const h = makeHarness()
    // Pre-create initial order state (as order.placed subscriber does)
    const preOpts = { ...common, loadOrder: async () => makeOrder("ord_race", h.snapshot.id) as never }
    await h.fulfilService.createFulfilOrderStates({
      order_id: "ord_race",
      order_number: "905",
      status: "new",
    })

    // Dispute webhook arrives before runOrderFulfilment finishes creating requests
    await recordPaymentAlert(h.container, {
      provider: "stripe",
      kind: "dispute",
      eventId: "evt_dispute_race_1",
      eventType: "charge.dispute.created",
      orderId: "ord_race",
      paymentRef: "pi_ord_race",
      reason: "Stripe charge.dispute.created: fraudulent",
    })

    const res = await runOrderFulfilment(h.container, "ord_race", preOpts)
    expect(res.status).toBe("needs_attention")
    expect(res.attentionReason).toContain("[dispute]")
    expect(res.manualReview).toBe(true)
    expect(h.requests[0].status).toBe("held_for_review")
    expect(h.states[0].status).toBe("needs_attention")

    // Recompute must NOT wipe needs_attention back to scheduled/held_for_review
    const recomputed = await recomputeFulfilOrderStatus(h.container, "ord_race")
    expect(recomputed).toBe("needs_attention")
    expect(h.states[0].status).toBe("needs_attention")
    expect(String(h.states[0].attention_reason)).toContain("[dispute]")

    // Line-only approval cannot release a payment-alert hold; order-level approval does.
    const byLine = await approveFulfilmentReview(
      h.container,
      { orderId: "ord_race", lineId: "li_ord_race", actor: "admin:owner" },
      preOpts
    )
    expect(byLine.heldCount).toBe(1)
    expect(h.requests[0].status).toBe("held_for_review")

    const byOrder = await approveFulfilmentReview(
      h.container,
      { orderId: "ord_race", actor: "admin:owner", reason: "Dispute resolved" },
      preOpts
    )
    expect(byOrder.heldCount).toBe(0)
    expect(h.requests[0].status).toBe("pending")
  })

  it("keeps the alert for staff but shows the customer a delivered order as delivered", async () => {
    const h = makeHarness()
    h.snapshot.canonical_answers = { [Object.keys(h.snapshot.canonical_answers)[0]]: "Anna" }
    const order = makeOrder("ord_sent", h.snapshot.id)
    const opts = { ...common, loadOrder: async () => order as never }
    await runOrderFulfilment(h.container, "ord_sent", opts)
    const step = async () =>
      (await buildOrderTrackingPayload(h.container as never, order as never, common.env as never)).status_step

    h.requests[0].status = "in_production"
    await recomputeFulfilOrderStatus(h.container, "ord_sent")
    await recordPaymentAlert(h.container, {
      provider: "stripe",
      kind: "refund",
      eventId: "evt_goodwill",
      eventType: "charge.refunded",
      orderId: "ord_sent",
      paymentRef: "pi_ord_sent",
      reason: "Stripe charge.refunded: goodwill",
    })
    expect(allRequestsShipped(h.requests as never)).toBe(false)

    Object.assign(h.requests[0], { status: "shipped", shipped_at: "2026-12-22T01:00:00Z" })
    expect(await recomputeFulfilOrderStatus(h.container, "ord_sent")).toBe("needs_attention")
    expect(await step()).toBe("shipped")

    Object.assign(h.requests[0], { status: "delivered", delivered_at: "2026-12-23T01:00:00Z" })
    expect(await recomputeFulfilOrderStatus(h.container, "ord_sent")).toBe("needs_attention")
    expect(await step()).toBe("delivered")
    expect(allRequestsShipped(h.requests as never)).toBe(true)
    expect(approvalWording(h.requests as never).button).toBe("Mark as reviewed")

    const reviewed = await approveFulfilmentReview(h.container, { orderId: "ord_sent", actor: "admin:owner" }, opts)
    expect(reviewed.status).toBe("delivered")
    expect(h.requests.map((r) => r.status)).toEqual(["delivered"])

    expect(approvalWording([{ status: "delivered" }, { status: "held_for_review" }]).button).toBe(
      "Approve for production"
    )
  })
})
