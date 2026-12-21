import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { OrderGraphRow } from "../../../lib/order-confirmation-builder"
import { POD_MODULE } from "../../pod"
import { loadRoutingConfig, type SupplySourceCandidate } from "../../pod/supply-selection"
import { DryRunFulfilAdapter } from "../adapters/dry-run"
import { MerchizeFulfilAdapter } from "../adapters/merchize"
import type { FulfilAdapter, FulfilSubmitRequest } from "../adapters/types"
import { FULFIL_MODULE } from "../index"
import FulfilModuleService, { type KnexLike } from "../service"
import { StaleStateTransitionError } from "../state-machine"
import {
  ADAPTER_CALL_TIMEOUT_MS,
  approveFulfilmentReview,
  cancelFulfilmentOrder,
  EMAIL_OUTBOX_STUCK_SENDING_THRESHOLD_MS,
  processShippedEmailOutbox,
  recoverStuckFulfilment,
  recoverSubmitUnknownRequest,
  rerouteOrderToSupplier,
  resumeFulfilmentReroute,
  runOrderFulfilment,
  STUCK_SUBMITTING_THRESHOLD_MS,
  transitionRequestStatus,
  verifyOrderPaymentEligible,
} from "../workflow"

const DATA_DIR = resolve(__dirname, "../../../../../../data")

const ROUTING_CONFIG = loadRoutingConfig(join(DATA_DIR, "suppliers", "routing.json"))

function createHarness() {
  const states: Array<Record<string, unknown>> = []
  const lines: Array<Record<string, unknown>> = []
  const requests: Array<Record<string, unknown>> = []
  const reroutes: Array<Record<string, unknown>> = []
  const emailOutbox: Array<Record<string, unknown>> = []
  const auditLogs: Array<Record<string, unknown>> = []
  const settings: Array<Record<string, unknown>> = []
  const snapshots = new Map<string, Record<string, unknown>>()
  let seq = 1
  const nextId = (p: string) => `${p}_${seq++}`

  const suppliers: Array<Record<string, unknown>> = [
    {
      id: "sup_merchize",
      code: "merchize",
      name: "Merchize",
      adapter_key: "merchize",
      mode: "dry-run",
      active: true,
      submissions_paused: false,
      ship_from_countries: ["US", "VN"],
      consecutive_poll_failures: 0,
      supplier_unreachable: false,
    },
    {
      id: "sup_backup",
      code: "sample-us",
      name: "Sample US Print",
      adapter_key: "dry-run",
      mode: "dry-run",
      active: true,
      submissions_paused: false,
      ship_from_countries: ["US"],
      consecutive_poll_failures: 0,
      supplier_unreachable: false,
    },
  ]

  const supplySources: SupplySourceCandidate[] = [
    {
      id: "src_orn_merchize",
      template_handle: "ornament",
      variant_key: "Size=3 in",
      supplier_code: "merchize",
      supplier_sku: "MCH-ORN-3IN",
      cost_minor: 500,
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
    {
      id: "src_orn_sample",
      template_handle: "ornament",
      variant_key: "Size=3 in",
      supplier_code: "sample-us",
      supplier_sku: "SUS-ORN-3IN",
      cost_minor: 620,
      currency: "USD",
      production_days_min: 2,
      production_days_max: 5,
      ship_from_country: "US",
      destination_countries: ["US"],
      priority: 2,
      active: true,
      supplier_active: true,
      placeholder: false,
    },
  ]

  const match = (row: Record<string, unknown>, f: Record<string, unknown> = {}) =>
    Object.entries(f).every(([k, v]) => row[k] === v)

  const fulfilService = {
    async listFulfilOrderStates(f: Record<string, unknown> = {}) {
      return states.filter((r) => match(r, f))
    },
    async listAllOrderStates(f: Record<string, unknown> = {}) {
      return states.filter((r) => match(r, f))
    },
    async createFulfilOrderStates(d: Record<string, unknown>) {
      const row = { id: nextId("flord"), created_at: new Date(), ...d }
      states.push(row)
      return row
    },
    async updateFulfilOrderStates(d: Record<string, unknown>) {
      const i = states.findIndex((s) => s.id === d.id)
      if (i === -1) throw new Error("state not found")
      states[i] = { ...states[i], ...d }
      return states[i]
    },
    async listFulfilOrderLines(f: Record<string, unknown> = {}) {
      return lines.filter((r) => match(r, f))
    },
    async listAllOrderLines(f: Record<string, unknown> = {}) {
      return lines.filter((r) => match(r, f))
    },
    async createFulfilOrderLines(d: Record<string, unknown>) {
      const row = { id: nextId("flln"), cancelled: false, ...d }
      lines.push(row)
      return row
    },
    async updateFulfilOrderLines(d: Record<string, unknown>) {
      const i = lines.findIndex((l) => l.id === d.id)
      if (i === -1) throw new Error("line not found")
      lines[i] = { ...lines[i], ...d }
      return lines[i]
    },
    async listFulfilRequests(f: Record<string, unknown> = {}) {
      return requests.filter((r) => match(r, f))
    },
    async listAllRequests(f: Record<string, unknown> = {}) {
      return requests.filter((r) => match(r, f))
    },
    async createFulfilRequests(d: Record<string, unknown>) {
      const dupTuple = requests.some(
        (r) =>
          r.order_id === d.order_id &&
          r.supplier_code === d.supplier_code &&
          r.ship_from_country === d.ship_from_country &&
          Number(r.generation || 1) === Number(d.generation || 1)
      )
      if (dupTuple || requests.some((r) => r.idempotency_key === d.idempotency_key)) {
        throw new Error("Unique constraint violation on fulfil_request")
      }
      const row = { id: nextId("flreq"), generation: 1, ...d }
      requests.push(row)
      return row
    },
    async updateFulfilRequests(d: Record<string, unknown>) {
      const i = requests.findIndex((r) => r.id === d.id)
      if (i === -1) throw new Error("request not found")
      requests[i] = { ...requests[i], ...d }
      return requests[i]
    },
    async listFulfilReroutes(f: Record<string, unknown> = {}) {
      return reroutes.filter((r) => match(r, f))
    },
    async listAllReroutes(f: Record<string, unknown> = {}) {
      return reroutes.filter((r) => match(r, f))
    },
    async createFulfilReroutes(d: Record<string, unknown>) {
      const row = { id: nextId("flrrt"), created_at: new Date(), ...d }
      reroutes.push(row)
      return row
    },
    async updateFulfilReroutes(d: Record<string, unknown>) {
      const i = reroutes.findIndex((r) => r.id === d.id)
      if (i !== -1) reroutes[i] = { ...reroutes[i], ...d }
      return reroutes[i]
    },
    async listFulfilEmailOutboxes(f: Record<string, unknown> = {}) {
      return emailOutbox.filter((r) => match(r, f))
    },
    async listAllEmailOutbox(f: Record<string, unknown> = {}) {
      return emailOutbox.filter((r) => match(r, f))
    },
    async createFulfilEmailOutboxes(d: Record<string, unknown>) {
      const row = { id: nextId("flmail"), ...d }
      emailOutbox.push(row)
      return row
    },
    async updateFulfilEmailOutboxes(d: Record<string, unknown>) {
      const i = emailOutbox.findIndex((r) => r.id === d.id)
      if (i !== -1) emailOutbox[i] = { ...emailOutbox[i], ...d }
      return emailOutbox[i]
    },
    async listFulfilAuditLogs(f: Record<string, unknown> = {}) {
      return auditLogs.filter((r) => match(r, f))
    },
    async listAllAuditLogs(f: Record<string, unknown> = {}) {
      return auditLogs.filter((r) => match(r, f))
    },
    async createFulfilAuditLogs(d: Record<string, unknown>) {
      const row = { id: nextId("flaud"), created_at: new Date(), ...d }
      auditLogs.push(row)
      return row
    },
    async listFulfilSettings(f: Record<string, unknown> = {}) {
      return settings.filter((r) => match(r, f))
    },
    async createFulfilSettings(d: Record<string, unknown>) {
      const row = { id: nextId("flset"), ...d }
      settings.push(row)
      return row
    },
    async updateFulfilSettings(d: Record<string, unknown>) {
      const i = settings.findIndex((r) => r.id === d.id)
      if (i !== -1) settings[i] = { ...settings[i], ...d }
      return settings[i]
    },
    transitionRequestStatusAtomic: FulfilModuleService.prototype.transitionRequestStatusAtomic,
    claimRequestForSubmission: FulfilModuleService.prototype.claimRequestForSubmission,
    claimEmailOutboxRow: FulfilModuleService.prototype.claimEmailOutboxRow,
    claimOrderForCancel: FulfilModuleService.prototype.claimOrderForCancel,
  }

  const podService = {
    async listAllPodSuppliers() {
      return suppliers
    },
    async updatePodSuppliers(d: Record<string, unknown>) {
      const i = suppliers.findIndex((s) => s.id === d.id)
      if (i !== -1) suppliers[i] = { ...suppliers[i], ...d }
      return suppliers[i]
    },
    async listAllSupplySourcesForTemplates() {
      return supplySources
    },
    async listPersonalisationSnapshots(f: Record<string, unknown> = {}) {
      if (typeof f.id === "string") {
        const s = snapshots.get(f.id)
        return s ? [s] : []
      }
      return [...snapshots.values()]
    },
  }

  let queryService: { graph: (cfg: Record<string, unknown>) => Promise<{ data: unknown[] }> } | null = null

  const container = {
    resolve(key: string) {
      if (key === FULFIL_MODULE) return fulfilService
      if (key === POD_MODULE) return podService
      if (key === ContainerRegistrationKeys.QUERY && queryService) return queryService
      throw new Error(`Unexpected resolve: ${key}`)
    },
  } as unknown as MedusaContainer

  return {
    container,
    fulfilService,
    podService,
    states,
    lines,
    requests,
    reroutes,
    emailOutbox,
    auditLogs,
    settings,
    suppliers,
    snapshots,
    setQueryService(q: typeof queryService) {
      queryService = q
    },
  }
}

function makeSnapshot(id: string, opts?: { lowResolution?: boolean }) {
  const tpl = JSON.parse(
    readFileSync(resolve(DATA_DIR, "templates", "ornament.json"), "utf8")
  ) as {
    handle: string
    version: number
    print_area: Record<string, unknown>
    personaliser_config: Record<string, unknown>
  }
  return {
    id,
    template_handle: tpl.handle,
    template_version: tpl.version,
    low_resolution: Boolean(opts?.lowResolution),
    resolved_config: {
      ...tpl.personaliser_config,
      print_area: tpl.print_area,
    },
    canonical_answers: { name: "Alex" },
  }
}

function makeOrder(id: string, overrides: Partial<OrderGraphRow> = {}): OrderGraphRow {
  return {
    id,
    display_id: 8001,
    email: "buyer@example.com",
    currency_code: "usd",
    status: "pending",
    payment_status: "captured",
    total: 24.99,
    created_at: new Date("2026-12-03T08:00:00.000Z").toISOString(),
    payment_collections: [
      {
        status: "completed",
        currency_code: "usd",
        captured_amount: 24.99,
        authorized_amount: 24.99,
        refunded_amount: 0,
      },
    ],
    shipping_address: {
      first_name: "Jordan",
      last_name: "Taylor",
      address_1: "123 Maple St",
      city: "Austin",
      province: "TX",
      postal_code: "78701",
      country_code: "US",
    },
    items: [
      {
        id: `li_${id}_1`,
        title: "Custom Ornament",
        variant_title: "3 in",
        variant_id: "var_orn_1",
        quantity: 1,
        unit_price: 24.99,
        total: 24.99,
        metadata: { _snapshot: `snap_${id}_1` },
      },
    ],
    ...overrides,
  }
}

let tmpDir = ""
const prevAssetSecret = process.env.ASSET_SIGNING_SECRET

describe("T08 fixes: fulfillment correctness (F2-F5, F10-F15, F26)", () => {
  beforeAll(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "pod-t08-fixes-"))
    process.env.ASSET_SIGNING_SECRET = "t08_fixes_test_asset_secret_0123456789"
  })

  afterAll(() => {
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true })
    if (prevAssetSecret === undefined) delete process.env.ASSET_SIGNING_SECRET
    else process.env.ASSET_SIGNING_SECRET = prevAssetSecret
  })

  // Item 14 (F2)
  it("Item 14 (F2): cancelling submitting or submit_unknown returns cancellation_needs_attention even without supplier_reference", async () => {
    for (const st of ["submitting", "submit_unknown"] as const) {
      const h = createHarness()
      h.states.push({
        id: "flord_1",
        order_id: `ord_f2_${st}`,
        status: "in_production",
      })
      h.requests.push({
        id: `flreq_${st}`,
        order_id: `ord_f2_${st}`,
        supplier_code: "merchize",
        adapter_key: "merchize",
        mode: "dry-run",
        ship_from_country: "US",
        generation: 1,
        idempotency_key: `key_${st}`,
        status: st,
        supplier_reference: null, // missing reference must NEVER be proof nothing was sent
      })

      const res = await cancelFulfilmentOrder(h.container, {
        orderId: `ord_f2_${st}`,
        actor: "admin",
        reason: "Customer asked to cancel",
      })

      expect(res.ok).toBe(false)
      expect(res.statusCode).toBe(409)
      expect(res.status).toBe("cancellation_needs_attention")
      expect(h.requests[0].status).toBe(st) // NOT cancelled!
      expect(h.states[0].status).toBe("cancellation_needs_attention")
    }
  })

  // Item 15 (F3, F12, F13)
  it("Item 15 (F3): refuses reroute when old request is submitting or submit_unknown", async () => {
    for (const st of ["submitting", "submit_unknown"] as const) {
      const h = createHarness()
      const ord = makeOrder(`ord_f3_${st}`)
      h.snapshots.set(`snap_${ord.id}_1`, makeSnapshot(`snap_${ord.id}_1`))
      h.states.push({
        id: "flord_1",
        order_id: ord.id,
        order_number: "8001",
        destination_country: "US",
        status: "in_production",
        currency: "USD",
      })
      h.requests.push({
        id: "flreq_old",
        order_id: ord.id,
        supplier_code: "merchize",
        adapter_key: "merchize",
        mode: "dry-run",
        ship_from_country: "US",
        generation: 1,
        idempotency_key: `idem_${st}`,
        status: st,
        supplier_reference: null,
      })
      h.lines.push({
        id: "flln_1",
        order_id: ord.id,
        order_line_item_id: `li_${ord.id}_1`,
        product_title: "Custom Ornament",
        template_handle: "ornament",
        variant_key: "Size=3 in",
        supplier_code: "merchize",
        ship_from_country: "US",
        request_id: "flreq_old",
        cancelled: false,
      })

      await expect(
        rerouteOrderToSupplier(
          h.container,
          { orderId: ord.id, targetSupplierCode: "sample-us", actor: "admin" },
          { dataDir: DATA_DIR, routingConfig: ROUTING_CONFIG, loadOrder: async () => ord }
        )
      ).rejects.toThrow(/reconcile/i)

      expect(h.requests).toHaveLength(1)
      expect(h.reroutes).toHaveLength(0)
      expect(h.auditLogs.some((a) => a.action === "reroute_refused")).toBe(true)
    }
  })

  it("Item 15 (F12): records durable reroute row first and resumes idempotently after mid-reroute crash", async () => {
    const h = createHarness()
    const ord = makeOrder("ord_f12")
    h.snapshots.set("snap_ord_f12_1", makeSnapshot("snap_ord_f12_1"))

    await runOrderFulfilment(h.container, ord.id, {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      bypassCancellationWindow: true,
      skipPrivateFileStore: true,
      maxPixelSide: 300,
      routingConfig: ROUTING_CONFIG,
      loadOrder: async () => ord,
      loadVariantInfo: async () => ({ templateHandle: "ornament", variantKey: "Size=3 in", printMode: "text-only" }),
    })
    expect(h.requests).toHaveLength(1)
    expect(h.requests[0].status).toBe("submitted")

    // Crash immediately after cancelling old request
    await expect(
      rerouteOrderToSupplier(
        h.container,
        { orderId: ord.id, targetSupplierCode: "sample-us", actor: "admin", reason: "Stockout" },
        {
          dataDir: DATA_DIR,
          devPrintDir: join(tmpDir, "print"),
          dryRunLogDir: tmpDir,
          skipPrivateFileStore: true,
          maxPixelSide: 300,
          routingConfig: ROUTING_CONFIG,
          loadOrder: async () => ord,
          onStepHook: (step) => {
            if (step === "after_reroute_cancelled_old") {
              throw new Error("Simulated worker crash after cancelling old request")
            }
          },
        }
      )
    ).rejects.toThrow(/Simulated worker crash/)

    expect(h.reroutes).toHaveLength(1)
    expect(h.reroutes[0].status).toBe("creating_replacement")
    expect(h.requests[0].status).toBe("cancelled")

    // Concurrent new reroute while one is in progress must be refused
    await expect(
      rerouteOrderToSupplier(
        h.container,
        { orderId: ord.id, targetSupplierCode: "sample-us", actor: "admin2" },
        { dataDir: DATA_DIR, routingConfig: ROUTING_CONFIG, loadOrder: async () => ord }
      )
    ).rejects.toThrow(/already in progress/)

    // Resume idempotently from the durable reroute row
    const resumed = await resumeFulfilmentReroute(h.container, String(h.reroutes[0].id), {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      skipPrivateFileStore: true,
      maxPixelSide: 300,
      routingConfig: ROUTING_CONFIG,
      loadOrder: async () => ord,
    })

    expect(resumed.submittedCount).toBe(1)
    expect(h.reroutes[0].status).toBe("completed")
    expect(h.requests).toHaveLength(2)
    expect(h.requests[1].supplier_code).toBe("sample-us")
    expect(h.requests[1].status).toBe("submitted")
  })

  it("Item 15 (F13): never attaches a line to a request whose status is beyond pending", async () => {
    const h = createHarness()
    const ord = makeOrder("ord_f13", {
      items: [
        {
          id: "li_f13_1",
          title: "Ornament 1",
          variant_title: "3 in",
          variant_id: "var_orn_1",
          quantity: 1,
          unit_price: 12.5,
          total: 12.5,
          metadata: { _snapshot: "snap_f13_1" },
        },
        {
          id: "li_f13_2",
          title: "Ornament 2",
          variant_title: "3 in",
          variant_id: "var_orn_1",
          quantity: 1,
          unit_price: 12.49,
          total: 12.49,
          metadata: { _snapshot: "snap_f13_2" },
        },
      ],
    })
    h.snapshots.set("snap_f13_1", makeSnapshot("snap_f13_1"))
    h.snapshots.set("snap_f13_2", makeSnapshot("snap_f13_2"))

    // Seed an already-submitted generation 1 request owning ONLY li_f13_1
    h.states.push({
      id: "flord_f13",
      order_id: ord.id,
      order_number: "8001",
      destination_country: "US",
      status: "in_production",
      currency: "USD",
    })
    h.requests.push({
      id: "flreq_g1_submitted",
      order_id: ord.id,
      supplier_code: "merchize",
      adapter_key: "merchize",
      mode: "dry-run",
      ship_from_country: "US",
      generation: 1,
      idempotency_key: `fulfil:${ord.id}:merchize:US:g1`,
      status: "submitted",
      supplier_reference: "dry_existing_g1",
    })
    h.lines.push({
      id: "flln_1",
      order_id: ord.id,
      order_line_item_id: "li_f13_1",
      product_title: "Ornament 1",
      template_handle: "ornament",
      variant_key: "Size=3 in",
      supplier_code: "merchize",
      supplier_sku: "MCH-ORN-3IN",
      ship_from_country: "US",
      unit_price_minor: 1250,
      line_revenue_minor: 1250,
      cost_minor: 500,
      cost_currency: "USD",
      request_id: "flreq_g1_submitted",
      cancelled: false,
    })

    // Running workflow discovers unattached li_f13_2: it must NOT attach to flreq_g1_submitted!
    await runOrderFulfilment(h.container, ord.id, {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      bypassCancellationWindow: true,
      skipPrivateFileStore: true,
      maxPixelSide: 300,
      routingConfig: ROUTING_CONFIG,
      loadOrder: async () => ord,
      loadVariantInfo: async () => ({ templateHandle: "ornament", variantKey: "Size=3 in", printMode: "text-only" }),
    })

    const line2 = h.lines.find((l) => l.order_line_item_id === "li_f13_2")
    expect(line2).toBeDefined()
    expect(line2?.request_id).not.toBe("flreq_g1_submitted")
    expect(h.requests).toHaveLength(2)
    expect(h.requests[1].generation).toBe(2)
  })

  // Item 16 (F4)
  it("Item 16 (F4): CAS rejects stale transition and PG CTE writes update + audit in one atomic statement", async () => {
    const h = createHarness()
    h.requests.push({
      id: "flreq_cas",
      order_id: "ord_cas",
      supplier_code: "merchize",
      status: "scheduled",
      generation: 1,
    })

    const staleSnapshot = {
      id: "flreq_cas",
      order_id: "ord_cas",
      status: "scheduled",
      generation: 1,
    }

    // Worker A advances scheduled -> pending -> submitting
    await transitionRequestStatus(
      h.fulfilService as unknown as FulfilModuleService,
      staleSnapshot,
      "pending",
      {},
      { actor: "workerA", reason: "window elapsed" }
    )
    const claimed = await h.fulfilService.claimRequestForSubmission("flreq_cas", "clm_a")
    expect(claimed).toBe(true)
    expect(h.requests[0].status).toBe("submitting")

    // Worker B tries to apply stale snapshot scheduled -> pending -> MUST fail with StaleStateTransitionError
    await expect(
      transitionRequestStatus(
        h.fulfilService as unknown as FulfilModuleService,
        staleSnapshot,
        "pending",
        {},
        { actor: "workerB", reason: "stale transition" }
      )
    ).rejects.toBeInstanceOf(StaleStateTransitionError)
    expect(h.requests[0].status).toBe("submitting")

    // Verify PostgreSQL path uses single atomic CTE (UPDATE + INSERT INTO fulfil_audit_log)
    const executedSql: string[] = []
    const mockPg: KnexLike = {
      async raw(sql: string) {
        executedSql.push(sql)
        return { rows: [{ id: "flreq_cas", old_status: "submitting" }] }
      },
    }
    await transitionRequestStatus(
      h.fulfilService as unknown as FulfilModuleService,
      { id: "flreq_cas", order_id: "ord_cas", status: "submitting", generation: 1 },
      "submitted",
      { supplier_reference: "ref_123" },
      { actor: "workerA", reason: "accepted" },
      { pg: mockPg, expectedClaimToken: "clm_a" }
    )
    expect(executedSql).toHaveLength(1)
    expect(executedSql[0]).toContain('UPDATE "fulfil_request"')
    expect(executedSql[0]).toContain('INSERT INTO "fulfil_audit_log"')
    expect(executedSql[0]).toContain('"claim_token" = ?')
    expect(executedSql[0]).toContain("FOR UPDATE")
  })

  // Item 17 (F5)
  it("Item 17 (F5): hard 30s adapter timeout + non-authoritative lookup keeps submit_unknown", async () => {
    expect(ADAPTER_CALL_TIMEOUT_MS).toBe(30_000)
    expect(ADAPTER_CALL_TIMEOUT_MS).toBeLessThan(STUCK_SUBMITTING_THRESHOLD_MS)

    // Merchize declares lookupIsAuthoritative === false
    const merchize = new MerchizeFulfilAdapter({
      baseUrl: "https://example.invalid",
      apiKey: "test_key",
      allowUnverified: true,
    })
    expect(merchize.capabilities().lookupIsAuthoritative).toBe(false)

    // Hanging submit times out and enters submit_unknown
    const h = createHarness()
    const ord = makeOrder("ord_f5")
    h.snapshots.set("snap_ord_f5_1", makeSnapshot("snap_ord_f5_1"))
    let submitCalls = 0
    const hangingNonAuthAdapter: FulfilAdapter = {
      key: "merchize",
      capabilities: () => ({
        ...new DryRunFulfilAdapter().capabilities(),
        key: "merchize",
        lookupIsAuthoritative: false,
      }),
      quote: (l) => new DryRunFulfilAdapter().quote(l),
      status: (r) => new DryRunFulfilAdapter().status(r),
      cancel: (r) => new DryRunFulfilAdapter().cancel(r),
      async submit(_req: FulfilSubmitRequest) {
        submitCalls += 1
        return new Promise(() => {
          // hangs forever
        })
      },
      async findByIdempotencyKey() {
        return { outcome: "not_found" }
      },
    }

    const res = await runOrderFulfilment(h.container, ord.id, {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      bypassCancellationWindow: true,
      skipPrivateFileStore: true,
      maxPixelSide: 300,
      adapterTimeoutMs: 40,
      routingConfig: ROUTING_CONFIG,
      adapterOverrides: { "dry-run": hangingNonAuthAdapter },
      loadOrder: async () => ord,
      loadVariantInfo: async () => ({ templateHandle: "ornament", variantKey: "Size=3 in", printMode: "text-only" }),
    })

    expect(submitCalls).toBe(1)
    expect(h.requests[0].status).toBe("submit_unknown")
    expect(res.status).toBe("needs_attention")

    // Recovery gets not_found from non-authoritative adapter -> MUST stay submit_unknown, NO resubmission!
    const rec = await recoverSubmitUnknownRequest(h.container, String(h.requests[0].id), {
      dataDir: DATA_DIR,
      adapterOverrides: { "dry-run": hangingNonAuthAdapter },
      loadOrder: async () => ord,
    })
    expect(rec.outcome).toBe("parked_needs_attention")
    expect(rec.status).toBe("submit_unknown")
    expect(submitCalls).toBe(1)
  })

  // Item 18 (F10)
  it("Item 18 (F10): partial review approval keeps request held; rebuilt print invalidates claim", async () => {
    const h = createHarness()
    const ord = makeOrder("ord_f10", {
      total: 49.98,
      payment_collections: [
        { status: "completed", currency_code: "usd", captured_amount: 49.98, refunded_amount: 0 },
      ],
      items: [
        {
          id: "li_f10_1",
          title: "Low-Res Photo 1",
          variant_title: "3 in",
          variant_id: "var_orn_1",
          quantity: 1,
          unit_price: 24.99,
          total: 24.99,
          metadata: { _snapshot: "snap_f10_1" },
        },
        {
          id: "li_f10_2",
          title: "Low-Res Photo 2",
          variant_title: "3 in",
          variant_id: "var_orn_1",
          quantity: 1,
          unit_price: 24.99,
          total: 24.99,
          metadata: { _snapshot: "snap_f10_2" },
        },
      ],
    })
    h.snapshots.set("snap_f10_1", makeSnapshot("snap_f10_1", { lowResolution: true }))
    h.snapshots.set("snap_f10_2", makeSnapshot("snap_f10_2", { lowResolution: true }))

    const opts = {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      bypassCancellationWindow: true,
      skipPrivateFileStore: true,
      maxPixelSide: 300,
      routingConfig: ROUTING_CONFIG,
      loadOrder: async () => ord,
      loadVariantInfo: async () => ({ templateHandle: "ornament", variantKey: "Size=3 in", printMode: "text-only" as const }),
    }

    const r1 = await runOrderFulfilment(h.container, ord.id, opts)
    expect(r1.status).toBe("held_for_review")
    expect(h.requests[0].status).toBe("held_for_review")

    // Approve ONLY line 1 -> request MUST stay held_for_review!
    const rPartial = await approveFulfilmentReview(
      h.container,
      { orderId: ord.id, lineId: "li_f10_1", actor: "admin" },
      opts
    )
    expect(rPartial.submittedCount).toBe(0)
    expect(h.requests[0].status).toBe("held_for_review")

    // Even if someone manually flips request to pending while line 2 is unapproved, claim MUST refuse!
    h.requests[0].status = "pending"
    const claimBlocked = await h.fulfilService.claimRequestForSubmission(
      String(h.requests[0].id),
      "clm_unapproved"
    )
    expect(claimBlocked).toBe(false)

    // Restore held_for_review and approve line 2 -> now BOTH lines approved for current print file -> submits!
    h.requests[0].status = "held_for_review"
    const rFull = await approveFulfilmentReview(
      h.container,
      { orderId: ord.id, lineId: "li_f10_2", actor: "admin" },
      opts
    )
    expect(rFull.submittedCount).toBe(1)
    expect(h.requests[0].status).toBe("submitted")

    // If print_file_key changes after approval, claim refuses until re-approved for new print file!
    h.requests[0].status = "pending"
    h.lines[0].print_file_key = "private/print/rebuilt_v2.png"
    const claimBlockedAfterRebuild = await h.fulfilService.claimRequestForSubmission(
      String(h.requests[0].id),
      "clm_stale_print"
    )
    expect(claimBlockedAfterRebuild).toBe(false)
  })

  // Item 19 (F11)
  it("Item 19 (F11): partial capture shortfall parks order with payment_incomplete and handles string refunds", async () => {
    const partialCaptureOrder = makeOrder("ord_f11_short", {
      total: 100,
      payment_collections: [
        { status: "completed", currency_code: "usd", captured_amount: 1, refunded_amount: 0 },
      ],
    })
    const checkShort = verifyOrderPaymentEligible(partialCaptureOrder, "captured")
    expect(checkShort).toEqual({ eligible: false, reason: "payment_incomplete" })

    const stringRefundOrder = makeOrder("ord_f11_strref", {
      total: 100,
      payment_collections: [
        { status: "completed", currency_code: "usd", captured_amount: "100.00", refunded_amount: "20.00" },
      ],
    })
    expect(verifyOrderPaymentEligible(stringRefundOrder, "captured").eligible).toBe(false)

    const authShortOrder = makeOrder("ord_f11_auth", {
      total: 100,
      payment_status: "authorized",
      payment_collections: [
        { status: "authorized", currency_code: "usd", authorized_amount: 50, refunded_amount: 0 },
      ],
    })
    expect(verifyOrderPaymentEligible(authShortOrder, "authorized")).toEqual({
      eligible: false,
      reason: "payment_incomplete",
    })

    // Workflow parks the shortfall order in FulfilOrderState with reason payment_incomplete
    const h = createHarness()
    h.snapshots.set("snap_ord_f11_short_1", makeSnapshot("snap_ord_f11_short_1"))
    const res = await runOrderFulfilment(h.container, partialCaptureOrder.id, {
      dataDir: DATA_DIR,
      bypassCancellationWindow: true,
      loadOrder: async () => partialCaptureOrder,
    })
    expect(res.status).toBe("needs_attention")
    expect(res.attentionReason).toBe("payment_incomplete")
    expect(h.states[0]?.status).toBe("needs_attention")
    expect(h.states[0]?.attention_reason).toBe("payment_incomplete")
    expect(h.requests).toHaveLength(0)
  })

  // Item 20 (F14)
  it("Item 20 (F14): recovery pages through orders from last 30 days and recovers orders past first page", async () => {
    const h = createHarness()
    const nowMs = new Date("2026-12-03T12:00:00.000Z").getTime()
    const recentIso = new Date(nowMs - 2 * 24 * 60 * 60 * 1000).toISOString()
    const oldIso = new Date(nowMs - 45 * 24 * 60 * 60 * 1000).toISOString()

    const allOrders: OrderGraphRow[] = [
      makeOrder("ord_p1", { created_at: recentIso }),
      makeOrder("ord_p2", { created_at: recentIso }),
      makeOrder("ord_p3", { created_at: recentIso }),
      makeOrder("ord_p4_old", { created_at: oldIso }),
      makeOrder("ord_p5_page3", { created_at: recentIso }),
    ]
    for (const o of allOrders) {
      h.snapshots.set(`snap_${o.id}_1`, makeSnapshot(`snap_${o.id}_1`))
    }
    // Pre-mark first 3 as already having state
    for (const id of ["ord_p1", "ord_p2", "ord_p3"]) {
      h.states.push({ id: `st_${id}`, order_id: id, status: "in_production" })
    }

    const pagesQueried: Array<{ skip?: number; take?: number }> = []
    h.setQueryService({
      async graph(cfg) {
        const p = (cfg.pagination || {}) as { skip?: number; take?: number }
        pagesQueried.push(p)
        const skip = p.skip || 0
        const take = p.take || 2
        return { data: allOrders.slice(skip, skip + take) }
      },
    })

    const rec = await recoverStuckFulfilment(h.container, {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      bypassCancellationWindow: true,
      skipPrivateFileStore: true,
      maxPixelSide: 300,
      nowMs,
      orderPageSize: 2,
      routingConfig: ROUTING_CONFIG,
      loadVariantInfo: async () => ({ templateHandle: "ornament", variantKey: "Size=3 in", printMode: "text-only" }),
    })

    expect(pagesQueried.length).toBe(3)
    expect(rec.missingOrdersRecovered).toBe(1) // ord_p5_page3 recovered; ord_p4_old (>30d) skipped!
    expect(h.states.some((s) => s.order_id === "ord_p5_page3")).toBe(true)
    expect(h.states.some((s) => s.order_id === "ord_p4_old")).toBe(false)
  })

  // Item 21 (F15)
  it("Item 21 (F15): global pause and per-supplier pause are enforced inside submission claim transaction", async () => {
    const h = createHarness()
    h.requests.push({
      id: "flreq_pause_1",
      order_id: "ord_pause_1",
      supplier_code: "merchize",
      status: "pending",
      generation: 1,
    })

    // 1. Per-supplier pause blocks claim even when request is pending
    h.suppliers[0].submissions_paused = true
    const blockedBySupplier = await h.fulfilService.claimRequestForSubmission(
      "flreq_pause_1",
      "clm_1",
      new Date(),
      ["pending"],
      null,
      { orderId: "ord_pause_1", podService: h.podService as never }
    )
    expect(blockedBySupplier).toBe(false)
    expect(h.requests[0].status).toBe("pending")

    // 2. Global DB pause blocks claim
    h.suppliers[0].submissions_paused = false
    h.settings.push({ id: "flset_1", key: "submissions_paused", value: "paused", reason: "Incident" })
    const blockedByGlobalDb = await h.fulfilService.claimRequestForSubmission(
      "flreq_pause_1",
      "clm_2",
      new Date(),
      ["pending"],
      null,
      { orderId: "ord_pause_1", podService: h.podService as never }
    )
    expect(blockedByGlobalDb).toBe(false)

    // 3. Unset FULFIL_SUBMISSIONS in production fails closed (F23 + F15)
    h.settings.length = 0
    const blockedByProdFailClosed = await h.fulfilService.claimRequestForSubmission(
      "flreq_pause_1",
      "clm_3",
      new Date(),
      ["pending"],
      null,
      {
        orderId: "ord_pause_1",
        env: { NODE_ENV: "production" },
        podService: h.podService as never,
      }
    )
    expect(blockedByProdFailClosed).toBe(false)

    // 4. Explicit active in production + unpaused supplier succeeds
    const allowed = await h.fulfilService.claimRequestForSubmission(
      "flreq_pause_1",
      "clm_4",
      new Date(),
      ["pending"],
      null,
      {
        orderId: "ord_pause_1",
        env: { NODE_ENV: "production", FULFIL_SUBMISSIONS: "active" },
        podService: h.podService as never,
      }
    )
    expect(allowed).toBe(true)
    expect(h.requests[0].status).toBe("submitting")
  })

  // Item 22 (F26)
  it("Item 22 (F26): email outbox claims sending before send, marks sent after, and flags >15m stuck sending without auto-resending", async () => {
    const h = createHarness()
    const baseMs = new Date("2026-12-03T10:00:00.000Z").getTime()
    h.requests.push({ id: "flreq_m1", order_id: "ord_m1", status: "shipped" })
    h.emailOutbox.push({
      id: "flmail_stuck",
      request_id: "flreq_m1",
      order_id: "ord_m1",
      tracking_number: "TRK_STUCK",
      customer_email: "a@example.com",
      payload_json: { orderNumber: "8001", customerEmail: "a@example.com" },
      status: "sending",
      claim_token: "mclm_old",
      claimed_at: new Date(baseMs - EMAIL_OUTBOX_STUCK_SENDING_THRESHOLD_MS - 60_000),
      attempts: 0,
      max_attempts: 5,
    })
    h.emailOutbox.push({
      id: "flmail_ok",
      request_id: "flreq_m1",
      order_id: "ord_m1",
      tracking_number: "TRK_OK",
      customer_email: "b@example.com",
      payload_json: { orderNumber: "8002", customerEmail: "b@example.com" },
      status: "pending",
      attempts: 0,
      max_attempts: 5,
      next_attempt_at: new Date(baseMs - 1000),
    })

    const sentPayloads: Array<{ orderNumber: string; observedStatusDuringSend: string }> = []
    const res = await processShippedEmailOutbox(h.container, {
      nowMs: baseMs,
      sendEmailImpl: async (data) => {
        const row = h.emailOutbox.find((r) => r.id === "flmail_ok")
        sentPayloads.push({
          orderNumber: data.orderNumber,
          observedStatusDuringSend: String(row?.status),
        })
        return { sent: true }
      },
    })

    // Stuck row was flagged for operator and NOT resent
    expect(res.stuckFlagged).toBe(1)
    expect(h.emailOutbox[0].status).toBe("needs_attention")
    expect(h.auditLogs.some((a) => a.action === "email_outbox_stuck_sending")).toBe(true)

    // Pending row was claimed as `sending` during send and marked `sent` after
    expect(res.sent).toBe(1)
    expect(sentPayloads).toEqual([{ orderNumber: "8002", observedStatusDuringSend: "sending" }])
    expect(h.emailOutbox[1].status).toBe("sent")
    expect(h.emailOutbox[1].claim_token).toBeTruthy()
    expect(h.emailOutbox[1].claimed_at).toBeTruthy()
  })
})
