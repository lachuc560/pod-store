import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { OrderGraphRow } from "../../../lib/order-confirmation-builder"
import { POD_MODULE } from "../../pod"
import type { SupplySourceCandidate } from "../../pod/supply-selection"
import FulfilModuleService from "../service"
import { FULFIL_MODULE } from "../index"
import {
  approveFulfilmentReview,
  DEFAULT_HIGH_VALUE_ORDER_REVIEW_USD,
  resolveHighValueOrderReviewMinor,
  runOrderFulfilment,
} from "../workflow"

const DATA_DIR = resolve(process.cwd(), "../../data")

function makeHarness() {
  let seq = 1
  const nextId = (p: string) => `${p}_${String(seq++).padStart(4, "0")}`
  const states: Array<Record<string, unknown>> = []
  const lines: Array<Record<string, unknown>> = []
  const requests: Array<Record<string, unknown>> = []
  const auditLogs: Array<Record<string, unknown>> = []
  const tpl = JSON.parse(readFileSync(join(DATA_DIR, "templates/ornament.json"), "utf8")) as {
    handle: string
    version: number
    print_area: Record<string, unknown>
    personaliser_config: { fields: Array<{ id: string; type: string }> } & Record<string, unknown>
  }
  const textField = tpl.personaliser_config.fields.find((f) => f.type === "text")!

  const suppliers = [
    {
      id: "podsup_1",
      code: "sample-us",
      name: "Sample US",
      adapter_key: "dry-run",
      mode: "dry-run",
      active: true,
      ship_from_countries: ["US"],
      submissions_paused: false,
      consecutive_poll_failures: 0,
      supplier_unreachable: false,
    },
  ]

  const supplySources: SupplySourceCandidate[] = [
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
  ]

  const snapshot = {
    id: "snap_hv_1",
    template_handle: tpl.handle,
    template_version: tpl.version,
    resolved_config: { ...tpl.personaliser_config, print_area: tpl.print_area },
    canonical_answers: { [textField.id]: "The Smiths" },
    low_resolution: false,
  }

  const matchFilter = (row: Record<string, unknown>, filter: Record<string, unknown>) =>
    Object.entries(filter).every(([k, v]) => row[k] === v)

  const fulfilService = {
    async listFulfilOrderStates(f: Record<string, unknown> = {}) {
      return states.filter((r) => matchFilter(r, f))
    },
    async createFulfilOrderStates(d: Record<string, unknown>) {
      const row = { id: nextId("flord"), ...d }
      states.push(row)
      return row
    },
    async updateFulfilOrderStates(d: Record<string, unknown>) {
      const row = states.find((r) => r.id === d.id)
      if (row) Object.assign(row, d)
      return row
    },
    async listAllOrderLines(f: Record<string, unknown> = {}) {
      return lines.filter((r) => matchFilter(r, f))
    },
    async listFulfilOrderLines(f: Record<string, unknown> = {}) {
      return lines.filter((r) => matchFilter(r, f))
    },
    async createFulfilOrderLines(d: Record<string, unknown>) {
      const row = { id: nextId("fll"), cancelled: false, ...d }
      lines.push(row)
      return row
    },
    async updateFulfilOrderLines(d: Record<string, unknown>) {
      const row = lines.find((r) => r.id === d.id)
      if (row) Object.assign(row, d)
      return row
    },
    async listAllRequests(f: Record<string, unknown> = {}) {
      return requests.filter((r) => matchFilter(r, f))
    },
    async listFulfilRequests(f: Record<string, unknown> = {}) {
      return requests.filter((r) => matchFilter(r, f))
    },
    async createFulfilRequests(d: Record<string, unknown>) {
      const row = { id: nextId("flreq"), ...d }
      requests.push(row)
      return row
    },
    async updateFulfilRequests(d: Record<string, unknown>) {
      const row = requests.find((r) => r.id === d.id)
      if (row) Object.assign(row, d)
      return row
    },
    async listFulfilSettings() {
      return []
    },
    async createFulfilAuditLogs(d: Record<string, unknown>) {
      const row = { id: nextId("flaud"), ...d }
      auditLogs.push(row)
      return row
    },
    transitionRequestStatusAtomic: FulfilModuleService.prototype.transitionRequestStatusAtomic,
    claimRequestForSubmission: FulfilModuleService.prototype.claimRequestForSubmission,
  }

  const podService = {
    async listAllPodSuppliers() {
      return suppliers
    },
    async listAllSupplySourcesForTemplates() {
      return supplySources
    },
    async listPersonalisationSnapshots(f: { id?: string }) {
      return f.id === snapshot.id ? [snapshot] : []
    },
  }

  const container = {
    resolve(key: string) {
      if (key === FULFIL_MODULE) return fulfilService
      if (key === POD_MODULE) return podService
      throw new Error(`Unexpected resolve: ${key}`)
    },
  }

  return { container, states, requests }
}

function makeOrder(id: string, totalMajor: number): OrderGraphRow {
  return {
    id,
    display_id: 9001,
    email: "buyer@example.com",
    currency_code: "usd",
    status: "pending",
    payment_status: "captured",
    total: totalMajor,
    shipping_address: {
      first_name: "Jamie",
      last_name: "Rivera",
      address_1: "742 Evergreen Terrace",
      city: "Austin",
      province: "us-tx",
      postal_code: "78701",
      country_code: "us",
    },
    payment_collections: [{ id: "paycol_1", status: "completed", captured_amount: totalMajor }],
    items: [
      {
        id: `li_${id}`,
        title: "Family Wreath Ornament",
        variant_id: "var_orn_3",
        quantity: 1,
        unit_price: totalMajor,
        subtotal: totalMajor,
        metadata: { _template: "ornament@1", _snapshot: "snap_hv_1" },
      },
    ],
  } as unknown as OrderGraphRow
}

describe("7.8 high-value order review hold", () => {
  let tmpDir: string
  beforeAll(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "pod-hv-"))
  })
  afterAll(() => rmSync(tmpDir, { recursive: true, force: true }))

  it("parses HIGH_VALUE_ORDER_REVIEW_USD safely with $250 default", () => {
    expect(resolveHighValueOrderReviewMinor({})).toBe(DEFAULT_HIGH_VALUE_ORDER_REVIEW_USD * 100)
    expect(resolveHighValueOrderReviewMinor({ HIGH_VALUE_ORDER_REVIEW_USD: "150" })).toBe(15000)
    expect(resolveHighValueOrderReviewMinor({ HIGH_VALUE_ORDER_REVIEW_USD: "0" })).toBeNull()
    expect(resolveHighValueOrderReviewMinor({ HIGH_VALUE_ORDER_REVIEW_USD: "off" })).toBeNull()
    expect(resolveHighValueOrderReviewMinor({ HIGH_VALUE_ORDER_REVIEW_USD: "false" })).toBeNull()
    expect(resolveHighValueOrderReviewMinor({ HIGH_VALUE_ORDER_REVIEW_USD: "invalid" })).toBe(25000)
  })

  it("submits orders below the threshold, holds orders at or above it until approved, and respects disable=0", async () => {
    const common = {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      bypassCancellationWindow: true,
      skipPrivateFileStore: true,
      maxPixelSide: 300,
      baseUrl: "https://shop.test",
      env: { ASSET_SIGNING_SECRET: "x".repeat(40), NODE_ENV: "test" },
      loadVariantInfo: async () => ({
        templateHandle: "ornament",
        variantKey: "Size=3 in",
        printMode: "text-only" as const,
      }),
    }

    // 1. Below threshold ($80) -> submits right away
    const hLow = makeHarness()
    const lowRes = await runOrderFulfilment(hLow.container, "ord_low", {
      ...common,
      loadOrder: async () => makeOrder("ord_low", 80),
    })
    expect(lowRes.status).toBe("in_production")
    expect(lowRes.submittedCount).toBe(1)
    expect(lowRes.heldCount).toBe(0)
    expect(lowRes.manualReview).toBe(false)

    // 2. Above threshold ($260) -> held_for_review until admin approves
    const hHigh = makeHarness()
    const heldRes = await runOrderFulfilment(hHigh.container, "ord_high", {
      ...common,
      loadOrder: async () => makeOrder("ord_high", 260),
    })
    expect(heldRes.status).toBe("held_for_review")
    expect(heldRes.heldCount).toBe(1)
    expect(heldRes.submittedCount).toBe(0)
    expect(heldRes.manualReview).toBe(true)
    expect(heldRes.manualReviewReasons.some((r) => r.includes("$260.00") && r.includes("$250.00"))).toBe(true)
    expect(hHigh.requests[0].status).toBe("held_for_review")

    const approvedRes = await approveFulfilmentReview(
      hHigh.container,
      { orderId: "ord_high", actor: "admin:owner", reason: "Verified payment & buyer" },
      { ...common, loadOrder: async () => makeOrder("ord_high", 260) }
    )
    expect(approvedRes.submittedCount).toBe(1)
    expect(approvedRes.heldCount).toBe(0)
    expect(hHigh.requests[0].status).toBe("submitted")
    expect(hHigh.requests[0].review_approved_by).toBe("admin:owner")
    expect(hHigh.states[0].review_approved_by).toBe("admin:owner")

    // Approving the only line does not approve the total; approving the order does.
    const hLine = makeHarness()
    const highOpts = { ...common, loadOrder: async () => makeOrder("ord_line", 260) }
    await runOrderFulfilment(hLine.container, "ord_line", highOpts)
    const byLine = await approveFulfilmentReview(
      hLine.container,
      { orderId: "ord_line", lineId: "li_ord_line", actor: "admin:owner" },
      highOpts
    )
    expect(byLine.submittedCount).toBe(0)
    expect(hLine.requests[0].status).toBe("held_for_review")
    expect(hLine.states[0].review_approved_by).toBeFalsy()
    const byOrder = await approveFulfilmentReview(
      hLine.container,
      { orderId: "ord_line", actor: "admin:owner" },
      highOpts
    )
    expect(byOrder.submittedCount).toBe(1)

    // 3. Disabled with HIGH_VALUE_ORDER_REVIEW_USD=0 -> $260 submits without hold
    const hOff = makeHarness()
    const offRes = await runOrderFulfilment(hOff.container, "ord_off", {
      ...common,
      env: { ...common.env, HIGH_VALUE_ORDER_REVIEW_USD: "0" },
      loadOrder: async () => makeOrder("ord_off", 260),
    })
    expect(offRes.submittedCount).toBe(1)
    expect(offRes.heldCount).toBe(0)
  })

  it("reaches both backend containers in production", () => {
    const compose = readFileSync(resolve(DATA_DIR, "../infra/docker-compose.prod.yml"), "utf8")
    expect(compose.match(/HIGH_VALUE_ORDER_REVIEW_USD: \$\{HIGH_VALUE_ORDER_REVIEW_USD:-250\}/g)).toHaveLength(2)
  })
})
