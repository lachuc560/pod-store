import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { OrderGraphRow } from "../../../lib/order-confirmation-builder"
import { POD_MODULE } from "../../pod"
import { FULFIL_MODULE } from "../index"
import FulfilModuleService from "../service"
import { parseMajorToMinorStrict } from "../state-machine"
import {
  MISSING_FULFIL_STATE_MIN_AGE_MS,
  recoverStuckFulfilment,
} from "../workflow"

const DATA_DIR = resolve(process.cwd(), "../../data")

const ROUTING_CONFIG = {
  version: 1,
  rules: [],
  default_rule: { prefer_ship_from_destination: true, order_by: ["priority", "cost_minor"] as const },
  manual_review: {
    high_value_order_minor: 50000,
    high_line_quantity: 20,
    min_margin_percent: 0,
    block_negative_margin: false,
    flag_low_resolution_photos: true,
    require_approval_for_photo_products: false,
  },
}

describe("fulfilment 15-minute paid-order recovery (T13 item 10)", () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "pod-t13-recovery-"))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it("ignores a paid order without fulfillment state under 15 minutes old, then recovers it once 15 minutes pass", async () => {
    expect(MISSING_FULFIL_STATE_MIN_AGE_MS).toBe(15 * 60 * 1000)

    const states: Array<Record<string, unknown>> = []
    const lines: Array<Record<string, unknown>> = []
    const requests: Array<Record<string, unknown>> = []
    const audits: Array<Record<string, unknown>> = []
    let seq = 1
    const nextId = (p: string) => `${p}_${seq++}`

    const paidAt = Date.parse("2026-12-04T10:00:00.000Z")
    const paidOrder: OrderGraphRow = {
      id: "ord_t13_15m_01",
      display_id: 9013,
      email: "recovery@example.com",
      currency_code: "usd",
      status: "pending",
      payment_status: "captured",
      created_at: new Date(paidAt).toISOString(),
      total: 39.95,
      shipping_address: {
        first_name: "Jamie",
        last_name: "Rivera",
        address_1: "742 Evergreen Terrace",
        city: "Austin",
        province: "TX",
        postal_code: "78701",
        country_code: "us",
      },
      payment_collections: [
        {
          status: "completed",
          currency_code: "usd",
          captured_amount: 39.95,
          payments: [
            {
              provider_id: "pp_manual-test_dev",
              amount: 39.95,
              captured_at: new Date(paidAt).toISOString(),
            },
          ],
        },
      ],
      items: [
        {
          id: "li_hoodie_1",
          title: "Pine Ridge Hoodie",
          variant_title: "L / Forest",
          variant_id: "var_hoodie_l",
          quantity: 1,
          unit_price: 39.95,
          subtotal: 39.95,
          metadata: {},
        },
      ],
    }

    const fulfilService = {
      async listFulfilOrderStates(f: Record<string, unknown> = {}) {
        return states.filter((s) => Object.entries(f).every(([k, v]) => s[k] === v))
      },
      async listAllOrderStates() {
        return [...states]
      },
      async createFulfilOrderStates(d: Record<string, unknown>) {
        const row = { id: nextId("flst"), ...d }
        states.push(row)
        return row
      },
      async updateFulfilOrderStates(d: Record<string, unknown>) {
        const idx = states.findIndex((s) => s.id === d.id)
        if (idx >= 0) states[idx] = { ...states[idx], ...d }
        return states[idx]
      },
      async listAllOrderLines(f: Record<string, unknown> = {}) {
        return lines.filter((l) => Object.entries(f).every(([k, v]) => l[k] === v))
      },
      async createFulfilOrderLines(d: Record<string, unknown>) {
        const row = { id: nextId("flln"), cancelled: false, ...d }
        lines.push(row)
        return row
      },
      async updateFulfilOrderLines(d: Record<string, unknown>) {
        const idx = lines.findIndex((l) => l.id === d.id)
        if (idx >= 0) lines[idx] = { ...lines[idx], ...d }
        return lines[idx]
      },
      async listFulfilRequests(f: Record<string, unknown> = {}) {
        return requests.filter((r) => Object.entries(f).every(([k, v]) => r[k] === v))
      },
      async listAllRequests(f: Record<string, unknown> = {}) {
        return requests.filter((r) => Object.entries(f).every(([k, v]) => r[k] === v))
      },
      async createFulfilRequests(d: Record<string, unknown>) {
        const row = { id: nextId("flreq"), ...d }
        requests.push(row)
        return row
      },
      async updateFulfilRequests(d: Record<string, unknown>) {
        const idx = requests.findIndex((r) => r.id === d.id)
        if (idx >= 0) requests[idx] = { ...requests[idx], ...d }
        return requests[idx]
      },
      async createFulfilAuditLogs(d: Record<string, unknown>) {
        const row = { id: nextId("flaud"), ...d }
        audits.push(row)
        return row
      },
      async listFulfilSettings() {
        return []
      },
      async listAllEmailOutbox() {
        return []
      },
      async listAllReroutes() {
        return []
      },
      transitionRequestStatusAtomic: FulfilModuleService.prototype.transitionRequestStatusAtomic,
      claimRequestForSubmission: FulfilModuleService.prototype.claimRequestForSubmission,
      claimEmailOutboxRow: FulfilModuleService.prototype.claimEmailOutboxRow,
      claimOrderForCancel: FulfilModuleService.prototype.claimOrderForCancel,
    }

    const podService = {
      async listAllPodSuppliers() {
        return [
          {
            id: "sup_sample",
            code: "sample-us",
            name: "Sample US",
            adapter_key: "dry-run",
            mode: "dry-run",
            active: true,
            submissions_paused: false,
          },
        ]
      },
      async listAllSupplySourcesForTemplates() {
        return [
          {
            id: "src_hoodie",
            supplier_id: "sup_sample",
            supplier_code: "sample-us",
            template_handle: "hoodie",
            variant_key: "Color=Forest|Size=L",
            supplier_sku: "US-HOODIE-L",
            cost_minor: 1450,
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
      },
      async listPersonalisationSnapshots() {
        return []
      },
    }

    const queryService = {
      async graph(cfg: { filters?: { id?: string } }) {
        if (cfg.filters?.id === paidOrder.id) {
          return { data: [paidOrder] }
        }
        // Return summary row WITHOUT items (matching real graphAllPaged in recoverStuckFulfilment)
        const { items: _omit, shipping_address: _omitAddr, ...summary } = paidOrder
        return { data: [summary] }
      },
    }

    const container = {
      resolve(key: string) {
        if (key === FULFIL_MODULE) return fulfilService
        if (key === POD_MODULE) return podService
        if (key === ContainerRegistrationKeys.QUERY) return queryService
        throw new Error(`Unexpected resolve: ${key}`)
      },
    }

    vi.stubEnv("FULFIL_SIGNING_SECRET", "test_signing_secret_for_recovery")
    const hoodie = JSON.parse(readFileSync(join(DATA_DIR, "templates/hoodie.json"), "utf8"))
    const sharedOpts = {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      bypassCancellationWindow: true,
      skipPrivateFileStore: true,
      maxPixelSide: 300,
      routingConfig: ROUTING_CONFIG,
      loadVariantInfo: async () => ({
        templateHandle: "hoodie",
        variantKey: "Color=Forest|Size=L",
        printMode: "art-and-text" as const,
        printArt: { hoodie: "print/demo-pine-ridge-art.png" },
        printConfig: { ...hoodie.personaliser_config, print_area: hoodie.print_area },
      }),
    }

    // At +10 minutes (under 15m): recovery job does NOT touch the order yet
    const tooEarly = await recoverStuckFulfilment(container, {
      ...sharedOpts,
      nowMs: paidAt + 10 * 60 * 1000,
    })
    expect(tooEarly.missingOrdersRecovered).toBe(0)
    expect(states).toHaveLength(0)

    // At +15 minutes: recovery job picks up the paid order, loads full order via queryOrderById,
    // creates FulfilOrderState, submits dry-run request, and writes dry-run payload!
    const recovered = await recoverStuckFulfilment(container, {
      ...sharedOpts,
      nowMs: paidAt + 15 * 60 * 1000,
    })
    expect(recovered.missingOrdersRecovered).toBe(1)
    expect(states).toHaveLength(1)
    expect(states[0].attention_reason ?? null).toBeNull()
    expect(states[0].status).toBe("in_production")
    expect(requests).toHaveLength(1)
    expect(requests[0].status).toBe("submitted")
    expect(existsSync(tmpDir)).toBe(true)
    const dryFiles = readdirSync(tmpDir).filter((f) => f.endsWith(".json"))
    expect(dryFiles.length).toBeGreaterThanOrEqual(1)

    // A design nobody can personalize has no snapshot. The supplier must still get its print file.
    const sent = JSON.parse(readFileSync(join(tmpDir, dryFiles[0]), "utf8"))
    expect(JSON.stringify(sent)).toMatch(/flprint_[^"]+\.png/)

    // And a line with nothing to print parks the order instead of reaching the supplier.
    for (const variant of [
      { printMode: "text-only" as const, printArt: null },
      { printMode: "art-and-text" as const, printArt: { hoodie: "print/demo-pine-ridge-art.png" } },
    ]) {
      states.length = 0
      requests.length = 0
      lines.length = 0
      await recoverStuckFulfilment(container, {
        dataDir: DATA_DIR,
        devPrintDir: join(tmpDir, "print"),
        dryRunLogDir: tmpDir,
        bypassCancellationWindow: true,
        skipPrivateFileStore: true,
        routingConfig: ROUTING_CONFIG,
        loadVariantInfo: async () => ({
          templateHandle: "hoodie",
          variantKey: "Color=Forest|Size=L",
          ...variant,
        }),
        nowMs: paidAt + 15 * 60 * 1000,
      })
      expect(states[0].attention_reason).toBe("print_file_missing")
      expect(requests).toHaveLength(0)
    }
  })

  it("parses Medusa BigNumber money objects strictly and still rejects empty/invalid objects", () => {
    expect(parseMajorToMinorStrict({ numeric: 18.95 }, "unit_price")).toBe(1895)
    expect(parseMajorToMinorStrict({ numeric_: 39.95 }, "unit_price")).toBe(3995)
    expect(parseMajorToMinorStrict({ value: "24.50" }, "unit_price")).toBe(2450)
    expect(parseMajorToMinorStrict({ raw_: { value: "12.95" } }, "unit_price")).toBe(1295)
    expect(() => parseMajorToMinorStrict({}, "unit_price")).toThrow(/Missing or invalid money/)
    expect(() => parseMajorToMinorStrict(null, "unit_price")).toThrow(/Missing or invalid money/)
    expect(() => parseMajorToMinorStrict({ numeric: -5 }, "unit_price")).toThrow(/Invalid money/)
  })
})
