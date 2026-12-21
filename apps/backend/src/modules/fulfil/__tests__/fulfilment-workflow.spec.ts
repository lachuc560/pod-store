import { Modules } from "@medusajs/framework/utils"
import { createHmac } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { processStripeWebhook } from "../../../api/webhooks/stripe/route"
import type { OrderGraphRow } from "../../../lib/order-confirmation-builder"
import { POD_MODULE } from "../../pod"
import type { SupplySourceCandidate } from "../../pod/supply-selection"
import { DryRunFulfilAdapter } from "../adapters/dry-run"
import type { FulfilAdapter, FulfilSubmitRequest } from "../adapters/types"
import FulfilModuleService from "../service"
import { FULFIL_MODULE } from "../index"
import { runSupplierDataImport } from "../supplier-import"
import {
  cancelFulfilmentOrder,
  rerouteOrderToSupplier,
  retryOrderFulfilment,
  runOrderFulfilment,
  syncOpenFulfilmentRequests,
} from "../workflow"

const DATA_DIR = resolve(process.cwd(), "../../data")

function loadTemplateJson(handle: string) {
  return JSON.parse(readFileSync(resolve(DATA_DIR, "templates", `${handle}.json`), "utf8")) as {
    handle: string
    version: number
    print_area: Record<string, unknown>
    personaliser_config: Record<string, unknown>
  }
}

/**
 * In-memory stateful fake container modeling FulfilModuleService, PodModuleService, and NotificationModule
 * so every workflow scenario (split order, partial failure + retry, duplicate webhook, re-route,
 * status sync + multi-parcel emails, cancellation window) executes end-to-end deterministically.
 */
function createInMemoryFulfilHarness() {
  let seq = 1
  const nextId = (prefix: string) => `${prefix}_${String(seq++).padStart(4, "0")}`

  const states: Array<Record<string, unknown>> = []
  const lines: Array<Record<string, unknown>> = []
  const requests: Array<Record<string, unknown>> = []
  const emailOutbox: Array<Record<string, unknown>> = []
  const auditLogs: Array<Record<string, unknown>> = []
  const settings: Array<Record<string, unknown>> = []
  const webhookEvents: Array<Record<string, unknown>> = []
  const snapshots = new Map<string, Record<string, unknown>>()
  const sentEmails: Array<{ to: string; template: string; data: Record<string, unknown> }> = []

  const suppliers: Array<Record<string, unknown>> = [
    {
      id: "podsup_1",
      code: "sample-us",
      name: "Sample US Print Partner",
      adapter_key: "dry-run",
      mode: "dry-run",
      active: true,
      ship_from_countries: ["US"],
      submissions_paused: false,
      consecutive_poll_failures: 0,
      supplier_unreachable: false,
    },
    {
      id: "podsup_2",
      code: "merchize",
      name: "Merchize",
      adapter_key: "merchize",
      mode: "dry-run",
      active: true,
      ship_from_countries: ["VN", "US"],
      submissions_paused: false,
      consecutive_poll_failures: 0,
      supplier_unreachable: false,
    },
  ]

  const supplySources: SupplySourceCandidate[] = [
    // Ornament: sample-us priority 1 (US), merchize priority 2 (VN)
    {
      id: "podsrc_orn_us",
      template_handle: "ornament",
      variant_key: "Size=3 in",
      supplier_code: "sample-us",
      supplier_sku: "SUS-ORNAMENT-3IN",
      cost_minor: 530,
      currency: "USD",
      production_days_min: 2,
      production_days_max: 4,
      ship_from_country: "US",
      destination_countries: ["US", "CA"],
      priority: 1,
      active: true,
      supplier_active: true,
      placeholder: true,
    },
    {
      id: "podsrc_orn_mz",
      template_handle: "ornament",
      variant_key: "Size=3 in",
      supplier_code: "merchize",
      supplier_sku: "MZ-ORNAMENT-3IN",
      cost_minor: 450,
      currency: "USD",
      production_days_min: 3,
      production_days_max: 5,
      ship_from_country: "VN",
      destination_countries: ["US", "CA", "GB", "AU"],
      priority: 2,
      active: true,
      supplier_active: true,
      placeholder: true,
    },
    // Plaque: merchize priority 1 (VN), sample-us priority 2 (US)
    {
      id: "podsrc_plq_mz",
      template_handle: "plaque",
      variant_key: "Size=5 x 7 in",
      supplier_code: "merchize",
      supplier_sku: "MZ-PLAQUE-5X7IN",
      cost_minor: 980,
      currency: "USD",
      production_days_min: 3,
      production_days_max: 5,
      ship_from_country: "VN",
      destination_countries: ["US", "CA", "GB", "AU"],
      priority: 1,
      active: true,
      supplier_active: true,
      placeholder: true,
    },
    {
      id: "podsrc_plq_us",
      template_handle: "plaque",
      variant_key: "Size=5 x 7 in",
      supplier_code: "sample-us",
      supplier_sku: "SUS-PLAQUE-5X7IN",
      cost_minor: 1060,
      currency: "USD",
      production_days_min: 2,
      production_days_max: 4,
      ship_from_country: "US",
      destination_countries: ["US", "CA"],
      priority: 2,
      active: true,
      supplier_active: true,
      placeholder: true,
    },
  ]

  const matchFilter = (row: Record<string, unknown>, filter: Record<string, unknown> = {}) =>
    Object.entries(filter).every(([k, v]) => row[k] === v)

  const reroutes: Array<Record<string, unknown>> = []
  const fulfilService = {
    async listFulfilReroutes(filter: Record<string, unknown> = {}) {
      return reroutes.filter((r) => matchFilter(r, filter))
    },
    async listAllReroutes(filter: Record<string, unknown> = {}) {
      return reroutes.filter((r) => matchFilter(r, filter))
    },
    async createFulfilReroutes(data: Record<string, unknown>) {
      const row = { id: nextId("flrrt"), created_at: new Date(), ...data }
      reroutes.push(row)
      return row
    },
    async updateFulfilReroutes(data: Record<string, unknown>) {
      const idx = reroutes.findIndex((r) => r.id === data.id)
      if (idx !== -1) reroutes[idx] = { ...reroutes[idx], ...data }
      return reroutes[idx]
    },
    async listFulfilOrderStates(filter: Record<string, unknown> = {}) {
      return states.filter((r) => matchFilter(r, filter))
    },
    async listAllOrderStates(filter: Record<string, unknown> = {}) {
      return states.filter((r) => matchFilter(r, filter))
    },
    async createFulfilOrderStates(data: Record<string, unknown>) {
      const row = { id: nextId("flord"), created_at: new Date(), ...data }
      states.push(row)
      return row
    },
    async updateFulfilOrderStates(data: Record<string, unknown>) {
      const idx = states.findIndex((r) => r.id === data.id)
      if (idx === -1) throw new Error(`State ${String(data.id)} not found`)
      states[idx] = { ...states[idx], ...data }
      return states[idx]
    },
    async listFulfilOrderLines(filter: Record<string, unknown> = {}) {
      return lines.filter((r) => matchFilter(r, filter))
    },
    async listAllOrderLines(filter: Record<string, unknown> = {}) {
      return lines.filter((r) => matchFilter(r, filter))
    },
    async createFulfilOrderLines(data: Record<string, unknown>) {
      const row = { id: nextId("flln"), ...data }
      lines.push(row)
      return row
    },
    async updateFulfilOrderLines(data: Record<string, unknown>) {
      const idx = lines.findIndex((r) => r.id === data.id)
      if (idx === -1) throw new Error(`Line ${String(data.id)} not found`)
      lines[idx] = { ...lines[idx], ...data }
      return lines[idx]
    },
    async listFulfilRequests(filter: Record<string, unknown> = {}) {
      return requests.filter((r) => matchFilter(r, filter))
    },
    async listAllRequests(filter: Record<string, unknown> = {}) {
      return requests.filter((r) => matchFilter(r, filter))
    },
    async createFulfilRequests(data: Record<string, unknown>) {
      if (requests.some((r) => r.idempotency_key === data.idempotency_key)) {
        throw new Error(`Duplicate idempotency_key: ${String(data.idempotency_key)}`)
      }
      const row = { id: nextId("flreq"), ...data }
      requests.push(row)
      return row
    },
    async updateFulfilRequests(data: Record<string, unknown>) {
      const idx = requests.findIndex((r) => r.id === data.id)
      if (idx === -1) throw new Error(`Request ${String(data.id)} not found`)
      requests[idx] = { ...requests[idx], ...data }
      return requests[idx]
    },
    async listFulfilEmailOutboxes(filter: Record<string, unknown> = {}) {
      return emailOutbox.filter((r) => matchFilter(r, filter))
    },
    async listAllEmailOutbox(filter: Record<string, unknown> = {}) {
      return emailOutbox.filter((r) => matchFilter(r, filter))
    },
    async createFulfilEmailOutboxes(data: Record<string, unknown>) {
      if (
        emailOutbox.some(
          (r) => r.request_id === data.request_id && r.tracking_number === data.tracking_number
        )
      ) {
        throw new Error("Duplicate email outbox row")
      }
      const row = { id: nextId("flmail"), ...data }
      emailOutbox.push(row)
      return row
    },
    async updateFulfilEmailOutboxes(data: Record<string, unknown>) {
      const idx = emailOutbox.findIndex((r) => r.id === data.id)
      if (idx !== -1) emailOutbox[idx] = { ...emailOutbox[idx], ...data }
      return emailOutbox[idx]
    },
    async listFulfilAuditLogs(filter: Record<string, unknown> = {}) {
      return auditLogs.filter((r) => matchFilter(r, filter))
    },
    async listAllAuditLogs(filter: Record<string, unknown> = {}) {
      return auditLogs.filter((r) => matchFilter(r, filter))
    },
    async createFulfilAuditLogs(data: Record<string, unknown>) {
      const row = { id: nextId("flaud"), created_at: new Date(), ...data }
      auditLogs.push(row)
      return row
    },
    async listFulfilSettings(filter: Record<string, unknown> = {}) {
      return settings.filter((r) => matchFilter(r, filter))
    },
    async createFulfilSettings(data: Record<string, unknown>) {
      const row = { id: nextId("flset"), ...data }
      settings.push(row)
      return row
    },
    async updateFulfilSettings(data: Record<string, unknown>) {
      const idx = settings.findIndex((r) => r.id === data.id)
      if (idx !== -1) settings[idx] = { ...settings[idx], ...data }
      return settings[idx]
    },
    transitionRequestStatusAtomic: FulfilModuleService.prototype.transitionRequestStatusAtomic,
    claimRequestForSubmission: FulfilModuleService.prototype.claimRequestForSubmission,
    claimEmailOutboxRow: FulfilModuleService.prototype.claimEmailOutboxRow,
    async claimOrderForCancel(
      orderId: string,
      actor: string,
      reason: string,
      now: Date = new Date(),
      opts?: { requirePreSubmit?: boolean }
    ) {
      const idx = states.findIndex((s) => s.order_id === orderId)
      if (idx === -1) return { claimed: false, reason: "Order state not found." }
      const st = states[idx]
      if (["cancelled", "delivered", "shipped", "partially_delivered"].includes(String(st.status))) {
        return { claimed: false, reason: `Cannot cancel order in state ${String(st.status)}.` }
      }
      if (opts?.requirePreSubmit !== false) {
        const orderReqs = requests.filter((r) => r.order_id === orderId)
        const beyond = orderReqs.some(
          (r) =>
            !["pending", "scheduled", "held_for_review", "cancelled", "failed"].includes(
              String(r.status)
            )
        )
        if (beyond) {
          return {
            claimed: false,
            reason: "This order has already been submitted to production and can no longer be canceled.",
          }
        }
      }
      states[idx] = {
        ...st,
        status: "cancel_requested",
        cancel_requested_at: now,
        cancel_requested_by: actor,
        cancel_reason: reason,
      }
      return { claimed: true }
    },
  }

  const podService = {
    async listAllPodSuppliers() {
      return suppliers
    },
    async createPodSuppliers(data: Record<string, unknown>) {
      const row = { id: nextId("podsup"), ...data }
      suppliers.push(row)
      return row
    },
    async updatePodSuppliers(data: Record<string, unknown>) {
      const idx = suppliers.findIndex((s) => s.id === data.id)
      if (idx !== -1) suppliers[idx] = { ...suppliers[idx], ...data }
      return suppliers[idx]
    },
    async listAllSupplySourcesForTemplates() {
      return supplySources
    },
    async createPodSupplySources(data: Record<string, unknown>) {
      const row = {
        id: nextId("podsrc"),
        ...(data as unknown as SupplySourceCandidate),
        supplier_active: true,
      }
      supplySources.push(row)
      return row
    },
    async updatePodSupplySources(data: Record<string, unknown>) {
      const idx = supplySources.findIndex((s) => s.id === data.id)
      if (idx !== -1) {
        supplySources[idx] = { ...supplySources[idx], ...(data as Partial<SupplySourceCandidate>) }
      }
      return supplySources[idx]
    },
    async listPersonalisationSnapshots(filter: Record<string, unknown> = {}) {
      const id = String(filter.id || "")
      const snap = snapshots.get(id)
      return snap ? [snap] : []
    },
    async listPodWebhookEvents(filter: Record<string, unknown> = {}) {
      return webhookEvents.filter((w) => matchFilter(w, filter))
    },
    async createPodWebhookEvents(data: Record<string, unknown>) {
      if (webhookEvents.some((w) => w.dedupe_key === data.dedupe_key)) {
        const err = new Error("duplicate key") as Error & { code?: string }
        err.code = "23505"
        throw err
      }
      const row = { id: `podwhk_${webhookEvents.length + 1}_${String(data.dedupe_key)}`, ...data }
      webhookEvents.push(row)
      return row
    },
    async deletePodWebhookEvents(id: string) {
      const idx = webhookEvents.findIndex((w) => w.id === id)
      if (idx >= 0) webhookEvents.splice(idx, 1)
    },
  }

  const notificationService = {
    async createNotifications(input: { to: string; template: string; data: Record<string, unknown> }) {
      sentEmails.push(input)
      return { id: nextId("mail") }
    },
  }

  const container = {
    resolve(token: string) {
      if (token === FULFIL_MODULE) return fulfilService
      if (token === POD_MODULE) return podService
      if (token === Modules.NOTIFICATION) return notificationService
      throw new Error(`Unexpected container resolve: ${token}`)
    },
  }

  return {
    container,
    states,
    lines,
    requests,
    snapshots,
    sentEmails,
    suppliers,
    supplySources,
  }
}

function makeSnapshot(handle: string, answers: Record<string, unknown>, id: string) {
  const tpl = loadTemplateJson(handle)
  return {
    id,
    template_handle: tpl.handle,
    template_version: tpl.version,
    resolved_config: {
      ...tpl.personaliser_config,
      print_area: tpl.print_area,
    },
    canonical_answers: answers,
    low_resolution: false,
  }
}

describe("fulfilment workflow, split orders, retries, webhooks, re-route, sync, and cancellation (T06 item 10)", () => {
  let tmpDir: string
  const prevSecret = process.env.FULFIL_SIGNING_SECRET

  beforeAll(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "pod-fulfil-wf-"))
    process.env.FULFIL_SIGNING_SECRET = "test_secret_for_workflow_spec"
  })

  afterAll(() => {
    rmSync(tmpDir, { recursive: true, force: true })
    if (prevSecret === undefined) delete process.env.FULFIL_SIGNING_SECRET
    else process.env.FULFIL_SIGNING_SECRET = prevSecret
  })

  it("1. happy path with one supplier: routes, renders print PNG, submits dry-run payload, and records margin estimate", async () => {
    const h = createInMemoryFulfilHarness()
    h.snapshots.set("podsnap_orn_1", makeSnapshot("ornament", { name: "Smith Family" }, "podsnap_orn_1"))

    const order: OrderGraphRow = {
      id: "order_happy_001",
      display_id: 2001,
      email: "happy@example.com",
      currency_code: "usd",
      payment_status: "captured",
      created_at: new Date().toISOString(),
      shipping_address: {
        first_name: "Jamie",
        last_name: "Smith",
        address_1: "100 Oak Ave",
        city: "Denver",
        province: "CO",
        postal_code: "80202",
        country_code: "us",
      },
      items: [
        {
          id: "li_orn_1",
          title: "Wreath Ornament",
          variant_title: "3 in",
          variant_id: "var_orn_3",
          quantity: 1,
          unit_price: 12.95,
          subtotal: 12.95,
          metadata: { _template: "ornament@1", _snapshot: "podsnap_orn_1", _data: { name: "Smith Family" } },
        },
      ],
    }

    const res = await runOrderFulfilment(h.container, order.id, {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      skipPrivateFileStore: true,
      bypassCancellationWindow: true,
      maxPrintPixelSide: 400,
      loadOrder: async () => order,
      loadVariantInfo: async () => ({
        templateHandle: "ornament",
        variantKey: "Size=3 in",
        printMode: "text-only",
      }),
    })

    expect(res.status).toBe("in_production")
    expect(res.requestCount).toBe(1)
    expect(res.submittedCount).toBe(1)
    expect(res.failedCount).toBe(0)
    expect(res.revenueMinor).toBe(1295)
    expect(res.costMinor).toBe(530)
    expect(res.marginMinor).toBe(765)
    expect(res.costIsEstimate).toBe(true)

    expect(existsSync(String(h.requests[0].payload_log_path))).toBe(true)
    expect(existsSync(String(h.lines[0].print_file_dev_path))).toBe(true)
  })

  it("2. order split across two suppliers: produces 2 payload files, 2 print files, and 2 multi-package shipped emails", async () => {
    const h = createInMemoryFulfilHarness()
    h.snapshots.set("podsnap_split_orn", makeSnapshot("ornament", { name: "Miller 2026" }, "podsnap_split_orn"))
    h.snapshots.set("podsnap_split_plq", makeSnapshot("plaque", { title: "Always & Forever" }, "podsnap_split_plq"))

    const order: OrderGraphRow = {
      id: "order_split_001",
      display_id: 2002,
      email: "split@example.com",
      currency_code: "usd",
      payment_status: "captured",
      created_at: new Date().toISOString(),
      shipping_address: {
        first_name: "Taylor",
        last_name: "Miller",
        address_1: "220 Pine St",
        city: "Seattle",
        province: "WA",
        postal_code: "98101",
        country_code: "US",
      },
      items: [
        {
          id: "li_split_orn",
          title: "Wreath Ornament",
          variant_title: "3 in",
          variant_id: "var_orn_3",
          quantity: 1,
          unit_price: 12.95,
          subtotal: 12.95,
          metadata: { _template: "ornament@1", _snapshot: "podsnap_split_orn", _data: { name: "Miller 2026" } },
        },
        {
          id: "li_split_plq",
          title: "Acrylic Song Plaque",
          variant_title: "5 x 7 in",
          variant_id: "var_plq_57",
          quantity: 1,
          unit_price: 29.95,
          subtotal: 29.95,
          metadata: { _template: "plaque@1", _snapshot: "podsnap_split_plq", _data: { title: "Always & Forever" } },
        },
      ],
    }

    const dryAdapter = new DryRunFulfilAdapter({ logDir: tmpDir, stepIntervalMs: 1000 })
    const res = await runOrderFulfilment(h.container, order.id, {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      skipPrivateFileStore: true,
      bypassCancellationWindow: true,
      maxPrintPixelSide: 400,
      adapterOverrides: { "dry-run": dryAdapter },
      loadOrder: async () => order,
      loadVariantInfo: async (vid) =>
        vid === "var_orn_3"
          ? { templateHandle: "ornament", variantKey: "Size=3 in", printMode: "text-only" }
          : { templateHandle: "plaque", variantKey: "Size=5 x 7 in", printMode: "text-only" },
    })

    expect(res.requestCount).toBe(2)
    expect(res.submittedCount).toBe(2)
    expect(res.failedCount).toBe(0)
    expect(existsSync(String(h.requests[0].payload_log_path))).toBe(true)
    expect(existsSync(String(h.requests[1].payload_log_path))).toBe(true)
    expect(existsSync(String(h.lines[0].print_file_dev_path))).toBe(true)
    expect(existsSync(String(h.lines[1].print_file_dev_path))).toBe(true)

    // Advance dry-run timer so both parcels ship -> triggers two split-shipment emails
    const syncRes = await syncOpenFulfilmentRequests(h.container, {
      nowMs: Date.now() + 2500,
      adapterOverrides: { "dry-run": dryAdapter },
    })
    expect(syncRes.polled).toBe(2)
    expect(syncRes.updated).toBe(2)
    expect(syncRes.shippedEmailsSent).toBe(2)
    expect(h.sentEmails).toHaveLength(2)
    expect(String(h.sentEmails[0].data.html)).toContain("2 separate packages")
    expect(String(h.sentEmails[1].data.html)).toContain("2 separate packages")
    expect(h.states[0].status).toBe("shipped")
  })

  it("3. adapter failure does not block another supplier, parks order in needs_attention, and retry submits only the failed one", async () => {
    const h = createInMemoryFulfilHarness()
    h.snapshots.set("podsnap_f_orn", makeSnapshot("ornament", { name: "One" }, "podsnap_f_orn"))
    h.snapshots.set("podsnap_f_plq", makeSnapshot("plaque", { title: "Two" }, "podsnap_f_plq"))

    const order: OrderGraphRow = {
      id: "order_fail_001",
      display_id: 2003,
      email: "fail@example.com",
      currency_code: "usd",
      payment_status: "captured",
      created_at: new Date().toISOString(),
      shipping_address: {
        first_name: "Casey",
        last_name: "Lee",
        address_1: "50 Elm St",
        city: "Boston",
        province: "MA",
        postal_code: "02108",
        country_code: "US",
      },
      items: [
        {
          id: "li_f_orn",
          title: "Wreath Ornament",
          variant_id: "var_orn_3",
          quantity: 1,
          unit_price: 12.95,
          subtotal: 12.95,
          metadata: { _template: "ornament@1", _snapshot: "podsnap_f_orn" },
        },
        {
          id: "li_f_plq",
          title: "Acrylic Plaque",
          variant_id: "var_plq_57",
          quantity: 1,
          unit_price: 29.95,
          subtotal: 29.95,
          metadata: { _template: "plaque@1", _snapshot: "podsnap_f_plq" },
        },
      ],
    }

    let merchizeShouldFail = true
    let sampleUsSubmits = 0
    let merchizeSubmits = 0
    const baseDry = new DryRunFulfilAdapter({ logDir: tmpDir })

    const flakyAdapter: FulfilAdapter = {
      key: "dry-run",
      capabilities: () => baseDry.capabilities(),
      quote: (l) => baseDry.quote(l),
      status: (ref, ctx) => baseDry.status(ref, ctx),
      cancel: (ref, ctx) => baseDry.cancel(ref, ctx),
      findByIdempotencyKey: (key) => baseDry.findByIdempotencyKey(key),
      async submit(req: FulfilSubmitRequest) {
        if (req.supplier_code === "merchize") {
          merchizeSubmits += 1
          if (merchizeShouldFail) throw new Error("Simulated upstream timeout")
        } else {
          sampleUsSubmits += 1
        }
        return baseDry.submit(req)
      },
    }

    const opts = {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      skipPrivateFileStore: true,
      bypassCancellationWindow: true,
      maxPrintPixelSide: 300,
      adapterOverrides: { "dry-run": flakyAdapter, merchize: flakyAdapter },
      loadOrder: async () => order,
      loadVariantInfo: async (vid: string) =>
        vid === "var_orn_3"
          ? { templateHandle: "ornament", variantKey: "Size=3 in", printMode: "text-only" as const }
          : { templateHandle: "plaque", variantKey: "Size=5 x 7 in", printMode: "text-only" as const },
    }

    const firstRun = await runOrderFulfilment(h.container, order.id, opts)
    expect(firstRun.status).toBe("needs_attention")
    expect(firstRun.submittedCount).toBe(1) // sample-us succeeded despite merchize failing!
    expect(firstRun.failedCount).toBe(1)
    expect(sampleUsSubmits).toBe(1)
    expect(merchizeSubmits).toBe(1)

    // Retry after supplier recovers: must NOT resubmit sample-us!
    merchizeShouldFail = false
    const retryRun = await retryOrderFulfilment(h.container, order.id, opts)
    expect(retryRun.status).toBe("in_production")
    expect(retryRun.submittedCount).toBe(2)
    expect(retryRun.failedCount).toBe(0)
    expect(sampleUsSubmits).toBe(1) // still 1!
    expect(merchizeSubmits).toBe(2)
  })

  it("4. duplicate webhook does not create a second fulfillment request", async () => {
    const h = createInMemoryFulfilHarness()
    h.snapshots.set("podsnap_wh_1", makeSnapshot("ornament", { name: "Webhook Test" }, "podsnap_wh_1"))

    const order: OrderGraphRow = {
      id: "order_webhook_001",
      display_id: 2004,
      email: "wh@example.com",
      currency_code: "usd",
      payment_status: "captured",
      created_at: new Date().toISOString(),
      shipping_address: {
        first_name: "Sam",
        last_name: "Ng",
        address_1: "1 Main St",
        city: "Portland",
        province: "OR",
        postal_code: "97201",
        country_code: "US",
      },
      items: [
        {
          id: "li_wh_1",
          title: "Wreath Ornament",
          variant_id: "var_orn_3",
          quantity: 1,
          unit_price: 12.95,
          subtotal: 12.95,
          metadata: { _template: "ornament@1", _snapshot: "podsnap_wh_1" },
        },
      ],
    }

    const secret = "whsec_unit_test_secret_123456"
    const nowSec = Math.floor(Date.now() / 1000)
    const rawBody = JSON.stringify({
      id: "evt_fulfil_dup_001",
      type: "payment_intent.succeeded",
      data: { object: { metadata: { order_id: order.id } } },
    })
    const sigHex = createHmac("sha256", secret).update(`${nowSec}.${rawBody}`).digest("hex")
    const sigHeader = `t=${nowSec},v1=${sigHex}`

    const fulfilOptions = {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      skipPrivateFileStore: true,
      bypassCancellationWindow: true,
      maxPrintPixelSide: 300,
      loadOrder: async () => order,
      loadVariantInfo: async () => ({
        templateHandle: "ornament",
        variantKey: "Size=3 in",
        printMode: "text-only" as const,
      }),
    }

    const first = await processStripeWebhook(h.container, {
      rawBody,
      signatureHeader: sigHeader,
      secret,
      nowSeconds: nowSec,
      fulfilOptions,
    })
    expect(first.status).toBe(200)
    expect(first.body.duplicate).toBe(false)
    expect(first.body.fulfilment_triggered).toBe(true)
    expect(h.requests).toHaveLength(1)

    // Exact duplicate webhook must be deduped and create zero new requests
    const second = await processStripeWebhook(h.container, {
      rawBody,
      signatureHeader: sigHeader,
      secret,
      nowSeconds: nowSec,
      fulfilOptions,
    })
    expect(second.status).toBe(200)
    expect(second.body.duplicate).toBe(true)
    expect(h.requests).toHaveLength(1)
  })

  it("5. re-routes an order line from merchize to sample-us, cancelling the old request and updating cost", async () => {
    const h = createInMemoryFulfilHarness()
    h.snapshots.set("podsnap_rr_1", makeSnapshot("plaque", { title: "Re-route Me" }, "podsnap_rr_1"))

    const order: OrderGraphRow = {
      id: "order_reroute_001",
      display_id: 2005,
      email: "rr@example.com",
      currency_code: "usd",
      payment_status: "captured",
      created_at: new Date().toISOString(),
      shipping_address: {
        first_name: "Pat",
        last_name: "Cole",
        address_1: "99 Lake Rd",
        city: "Chicago",
        province: "IL",
        postal_code: "60601",
        country_code: "US",
      },
      items: [
        {
          id: "li_rr_plq",
          title: "Acrylic Plaque",
          variant_id: "var_plq_57",
          quantity: 1,
          unit_price: 29.95,
          subtotal: 29.95,
          metadata: { _template: "plaque@1", _snapshot: "podsnap_rr_1" },
        },
      ],
    }

    const opts = {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      skipPrivateFileStore: true,
      bypassCancellationWindow: true,
      maxPrintPixelSide: 300,
      loadOrder: async () => order,
      loadVariantInfo: async () => ({
        templateHandle: "plaque",
        variantKey: "Size=5 x 7 in",
        printMode: "text-only" as const,
      }),
    }

    const initial = await runOrderFulfilment(h.container, order.id, opts)
    expect(initial.costMinor).toBe(980) // merchize priority 1
    expect(h.lines[0].supplier_code).toBe("merchize")

    const rerouted = await rerouteOrderToSupplier(
      h.container,
      { orderId: order.id, targetSupplierCode: "sample-us", reason: "Faster US turnaround" },
      opts
    )
    expect(rerouted.status).toBe("in_production")
    expect(rerouted.costMinor).toBe(1060) // updated to sample-us cost!
    expect(h.lines[0].supplier_code).toBe("sample-us")
    expect(String(h.lines[0].routing_reason)).toContain("Faster US turnaround")

    const cancelledOld = h.requests.find((r) => r.supplier_code === "merchize")
    const activeNew = h.requests.find((r) => r.supplier_code === "sample-us")
    expect(cancelledOld?.status).toBe("cancelled")
    expect(activeNew?.status).toBe("submitted")
  })

  it("6. cancellation inside window (before submission), blocked after submission, and blocked outside window", async () => {
    const h = createInMemoryFulfilHarness()
    h.snapshots.set("podsnap_can_1", makeSnapshot("ornament", { name: "Cancel Test" }, "podsnap_can_1"))

    const baseTime = Date.parse("2026-12-03T10:00:00.000Z")
    const order: OrderGraphRow = {
      id: "order_cancel_001",
      display_id: 2006,
      email: "cancel@example.com",
      currency_code: "usd",
      payment_status: "captured",
      created_at: new Date(baseTime).toISOString(),
      shipping_address: {
        first_name: "Alex",
        last_name: "Kim",
        address_1: "12 Park Pl",
        city: "Miami",
        province: "FL",
        postal_code: "33101",
        country_code: "US",
      },
      items: [
        {
          id: "li_can_1",
          title: "Wreath Ornament",
          variant_id: "var_orn_3",
          quantity: 1,
          unit_price: 12.95,
          subtotal: 12.95,
          metadata: { _template: "ornament@1", _snapshot: "podsnap_can_1" },
        },
      ],
    }

    // Prepare without submitting yet (request stays pending)
    await runOrderFulfilment(h.container, order.id, {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      skipPrivateFileStore: true,
      bypassCancellationWindow: true,
      maxPrintPixelSide: 300,
      prepareOnly: true,
      loadOrder: async () => order,
      loadVariantInfo: async () => ({
        templateHandle: "ornament",
        variantKey: "Size=3 in",
        printMode: "text-only",
      }),
    })

    // Outside 60-minute window (90 min later) -> rejected
    const outsideRes = await cancelFulfilmentOrder(h.container, {
      orderId: order.id,
      actor: "customer",
      orderCreatedAt: order.created_at,
      nowMs: baseTime + 90 * 60_000,
      dataDir: DATA_DIR,
    })
    expect(outsideRes.ok).toBe(false)
    expect(outsideRes.statusCode).toBe(409)

    // Inside 60-minute window (20 min later, not yet submitted) -> succeeds
    const insideRes = await cancelFulfilmentOrder(h.container, {
      orderId: order.id,
      actor: "customer",
      orderCreatedAt: order.created_at,
      nowMs: baseTime + 20 * 60_000,
      dataDir: DATA_DIR,
      cancelCommerceOrder: async () => {},
    })
    expect(insideRes.ok).toBe(true)
    expect(h.states[0].status).toBe("cancelled")

    // Second order already submitted -> customer cancel inside window must be rejected
    const h2 = createInMemoryFulfilHarness()
    h2.snapshots.set("podsnap_can_1", makeSnapshot("ornament", { name: "Submitted" }, "podsnap_can_1"))
    const order2: OrderGraphRow = { ...order, id: "order_cancel_002", display_id: 2007 }
    await runOrderFulfilment(h2.container, order2.id, {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      skipPrivateFileStore: true,
      bypassCancellationWindow: true,
      maxPrintPixelSide: 300,
      loadOrder: async () => order2,
      loadVariantInfo: async () => ({
        templateHandle: "ornament",
        variantKey: "Size=3 in",
        printMode: "text-only",
      }),
    })
    const afterSubmitRes = await cancelFulfilmentOrder(h2.container, {
      orderId: order2.id,
      actor: "customer",
      orderCreatedAt: order2.created_at,
      nowMs: baseTime + 10 * 60_000,
      dataDir: DATA_DIR,
    })
    expect(afterSubmitRes.ok).toBe(false)
    expect(afterSubmitRes.statusCode).toBe(409)
    expect(afterSubmitRes.error).toContain("submitted to production")
  })

  it("7. supplier data import supports dry-run diff before applying and is idempotent", async () => {
    const h = createInMemoryFulfilHarness()
    h.suppliers.length = 0
    h.supplySources.length = 0

    const dry = await runSupplierDataImport(h.container, { apply: false, dataDir: DATA_DIR })
    expect(dry.ok).toBe(true)
    expect(dry.applied).toBe(false)
    expect(dry.summary.suppliers_created).toBe(2)
    expect(dry.summary.sources_created).toBeGreaterThanOrEqual(260)
    expect(h.suppliers).toHaveLength(0) // untouched on dry-run!

    const applied = await runSupplierDataImport(h.container, { apply: true, dataDir: DATA_DIR })
    expect(applied.ok).toBe(true)
    expect(applied.applied).toBe(true)
    expect(h.suppliers).toHaveLength(2)

    const second = await runSupplierDataImport(h.container, { apply: true, dataDir: DATA_DIR })
    expect(second.ok).toBe(true)
    expect(second.summary.suppliers_created).toBe(0)
    expect(second.summary.suppliers_updated).toBe(0)
    expect(second.summary.sources_created).toBe(0)
    expect(second.summary.sources_updated).toBe(0)
  })
})
