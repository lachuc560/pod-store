import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  loadRoutingConfig,
  routeSupplySource,
  type RoutingConfig,
  type SupplySourceCandidate,
} from "../../pod/supply-selection"
import { DryRunFulfilAdapter } from "../adapters/dry-run"
import { ManualFulfilAdapter, parseManualTrackingImportCsv } from "../adapters/manual"
import { MerchizeFulfilAdapter } from "../adapters/merchize"
import { MERCHIZE_UNVERIFIED_COUNT, MERCHIZE_UNVERIFIED_FIELDS } from "../adapters/merchize-map"
import {
  describeAdapterKeyStatus,
  resolveSupplierRuntimeAdapter,
} from "../adapters/registry"
import type { FulfilSubmitRequest } from "../adapters/types"
import merchizeFixtures from "./fixtures/merchize-fixtures.json"

function makeCandidate(overrides: Partial<SupplySourceCandidate>): SupplySourceCandidate {
  return {
    template_handle: "ornament",
    variant_key: "Size=3 in",
    supplier_code: "sample-us",
    supplier_sku: "SUS-ORN-3IN",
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
    ...overrides,
  }
}

function makeSampleRequest(overrides: Partial<FulfilSubmitRequest> = {}): FulfilSubmitRequest {
  return {
    request_id: "flreq_test_001",
    idempotency_key: "order_test_1:merchize:VN",
    order_id: "order_test_1",
    order_number: "1042",
    supplier_code: "merchize",
    ship_from_country: "VN",
    customer_email: "buyer@example.com",
    shipping_address: {
      first_name: "Alex",
      last_name: "Rivera",
      address_1: "123 Cedar Ln",
      address_2: "Apt 4",
      city: "Austin",
      province: "TX",
      postal_code: "78701",
      country_code: "US",
      phone: "5125550199",
    },
    lines: [
      {
        line_item_id: "item_plaque_1",
        title: "Our Song Acrylic Plaque",
        variant_title: "5 x 7 in",
        template_handle: "plaque",
        variant_key: "Size=5 x 7 in",
        supplier_sku: "MZ-PLAQUE-5X7IN",
        quantity: 1,
        unit_price_minor: 2995,
        unit_cost_minor: 980,
        currency: "USD",
        print_file_url: "http://localhost:59000/fulfil/assets?key=test.png&exp=9999999999&sig=abc",
        print_file_local_path: null,
        print_width_px: 1500,
        print_height_px: 2100,
        photo_signed_urls: {},
        personalisation_answers: [{ label: "Title", value: "Our Song" }],
      },
    ],
    created_at: "2026-12-03T01:00:00.000Z",
    ...overrides,
  }
}

describe("routing rules (data/suppliers/routing.json) and adapters (T06 items 1-3)", () => {
  let tmpDir: string

  beforeAll(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "pod-fulfil-adapters-"))
  })

  afterAll(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it("loads data/suppliers/routing.json and routes domestic priority, cross-border fallback, and no-source cases", () => {
    const routingCfg = loadRoutingConfig(resolve(process.cwd(), "../../data/suppliers/routing.json"))
    expect(routingCfg.rules.length).toBeGreaterThanOrEqual(2)

    const sources: SupplySourceCandidate[] = [
      // Both priority 1 for US: domestic US should beat cheaper overseas VN under domestic-priority rule
      makeCandidate({
        supplier_code: "merchize",
        ship_from_country: "VN",
        priority: 1,
        cost_minor: 450,
        destination_countries: ["US", "CA", "GB", "AU"],
      }),
      makeCandidate({
        supplier_code: "sample-us",
        ship_from_country: "US",
        priority: 1,
        cost_minor: 530,
        destination_countries: ["US", "CA"],
      }),
      // Inactive higher priority source must be ignored
      makeCandidate({
        supplier_code: "disabled-us",
        ship_from_country: "US",
        priority: 1,
        cost_minor: 100,
        active: false,
        destination_countries: ["US"],
      }),
    ]

    const usDecision = routeSupplySource(
      sources,
      { templateHandle: "ornament", variantKey: "Size=3 in", destinationCountry: "US" },
      routingCfg
    )
    expect(usDecision.source?.supplier_code).toBe("sample-us")
    expect(usDecision.matchedRuleId).toBe("domestic-priority")
    expect(usDecision.reason).toContain("domestic-priority")

    // GB has no domestic source -> falls back to priority-fallback (merchize)
    const gbDecision = routeSupplySource(
      sources,
      { templateHandle: "ornament", variantKey: "Size=3 in", destinationCountry: "GB" },
      routingCfg
    )
    expect(gbDecision.source?.supplier_code).toBe("merchize")
    expect(gbDecision.matchedRuleId).toBe("priority-fallback")

    // JP has no eligible source -> returns null with clear reason
    const jpDecision = routeSupplySource(
      sources,
      { templateHandle: "ornament", variantKey: "Size=3 in", destinationCountry: "JP" },
      routingCfg
    )
    expect(jpDecision.source).toBeNull()
    expect(jpDecision.reason).toContain("No eligible active supply source")
  })

  it("supports custom routing rules (e.g. always prefer domestic over priority)", () => {
    const domesticAlways: RoutingConfig = {
      version: 1,
      rules: [
        {
          id: "always-domestic",
          description: "Prefer ship_from == destination regardless of priority",
          match: { ship_from_equals_destination: true },
          sort: ["priority_asc", "cost_minor_asc"],
        },
        {
          id: "fallback",
          description: "Fallback by priority then cost",
          match: {},
          sort: ["priority_asc", "cost_minor_asc"],
        },
      ],
    }

    const sources: SupplySourceCandidate[] = [
      makeCandidate({ supplier_code: "merchize", ship_from_country: "VN", priority: 1, cost_minor: 980 }),
      makeCandidate({ supplier_code: "sample-us", ship_from_country: "US", priority: 2, cost_minor: 1060 }),
    ]

    const decision = routeSupplySource(
      sources,
      { templateHandle: "ornament", variantKey: "Size=3 in", destinationCountry: "US" },
      domesticAlways
    )
    expect(decision.source?.supplier_code).toBe("sample-us")
    expect(decision.matchedRuleId).toBe("always-domestic")
  })

  it("resolves explicit dry-run mode and refuses live Merchize without env keys (never silent fallback or secret leak)", () => {
    const envWithoutKeys = {}
    const resolved = resolveSupplierRuntimeAdapter("merchize", envWithoutKeys, { mode: "dry-run" })
    expect(resolved.configuredKey).toBe("merchize")
    expect(resolved.effectiveKey).toBe("dry-run")
    expect(resolved.keyConfigured).toBe(false)
    expect(resolved.mode).toBe("dry-run")

    expect(() =>
      resolveSupplierRuntimeAdapter("merchize", envWithoutKeys, { mode: "live" })
    ).toThrow(/supplier_not_configured/)

    const statusUnset = describeAdapterKeyStatus("merchize", envWithoutKeys, "live")
    expect(statusUnset.key_status).toBe("not_set")
    expect(statusUnset.effective_key).toBe("unconfigured")

    const secretVal = "super_secret_key_value_should_never_appear"
    const statusSet = describeAdapterKeyStatus("merchize", {
      MERCHIZE_API_BASE_URL: "https://api.supplier.test/bo-api",
      MERCHIZE_API_KEY: secretVal,
    }, "live")
    expect(statusSet.key_status).toBe("set")
    expect(statusSet.effective_key).toBe("merchize")
    expect(JSON.stringify(statusSet)).not.toContain(secretVal)
  })

  it("dry-run adapter writes payload JSON and advances through states on timer", async () => {
    const adapter = new DryRunFulfilAdapter({ logDir: tmpDir, stepIntervalMs: 1000 })
    const req = makeSampleRequest({ supplier_code: "sample-us", order_number: "9001" })
    const sub = await adapter.submit(req)

    expect(sub.dry_run).toBe(true)
    expect(sub.reference.startsWith("dry_")).toBe(true)
    expect(sub.payload_log_path).toBeTruthy()
    expect(existsSync(sub.payload_log_path!)).toBe(true)

    const written = JSON.parse(readFileSync(sub.payload_log_path!, "utf8")) as Record<string, unknown>
    expect(written.dry_run).toBe(true)
    expect(written.supplier_code).toBe("sample-us")

    const t0 = Date.parse(sub.submitted_at)
    expect((await adapter.status(sub.reference, { submitted_at: sub.submitted_at, nowMs: t0 + 200 })).status).toBe("submitted")
    expect((await adapter.status(sub.reference, { submitted_at: sub.submitted_at, nowMs: t0 + 1200 })).status).toBe("in_production")

    const shipped = await adapter.status(sub.reference, { submitted_at: sub.submitted_at, nowMs: t0 + 2500 })
    expect(shipped.status).toBe("shipped")
    expect(shipped.tracking_number).toMatch(/^DRYTRK/)

    const delivered = await adapter.status(sub.reference, { submitted_at: sub.submitted_at, nowMs: t0 + 3500 })
    expect(delivered.status).toBe("delivered")

    const cancelRes = await adapter.cancel(sub.reference, { current_status: "submitted" })
    expect(cancelRes.cancelled).toBe(true)
  })

  it("manual adapter generates CSV export + print bundle and parses tracking CSV import", async () => {
    const fakePng = join(tmpDir, "sample-print.png")
    writeFileSync(fakePng, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))

    const adapter = new ManualFulfilAdapter({ logDir: tmpDir })
    const req = makeSampleRequest({
      supplier_code: "local-workshop",
      order_number: "9002",
      lines: [
        {
          ...makeSampleRequest().lines[0],
          print_file_local_path: fakePng,
        },
      ],
    })
    const sub = await adapter.submit(req)

    expect(sub.dry_run).toBe(false)
    expect(sub.manual_export_csv_path && existsSync(sub.manual_export_csv_path)).toBe(true)
    expect(sub.manual_bundle_dir && existsSync(join(sub.manual_bundle_dir, "manifest.json"))).toBe(true)
    expect(existsSync(join(sub.manual_bundle_dir!, "order.csv"))).toBe(true)

    const csvText = readFileSync(sub.manual_export_csv_path!, "utf8")
    expect(csvText).toContain("MZ-PLAQUE-5X7IN")
    expect(csvText).toContain("Our Song")

    const parsedTracking = parseManualTrackingImportCsv(
      `reference,carrier,tracking_number,tracking_url\n${sub.reference},UPS,1Z999AA10123456784,https://tracking.example.test/1Z999`
    )
    expect(parsedTracking).toHaveLength(1)
    expect(parsedTracking[0].reference).toBe(sub.reference)
    expect(parsedTracking[0].tracking_number).toBe("1Z999AA10123456784")
  })

  it("merchize adapter refuses to start without env vars and works against recorded fixture payloads (never live API)", async () => {
    expect(() => new MerchizeFulfilAdapter({}, {})).toThrow(/MERCHIZE_API_BASE_URL/)
    expect(() => new MerchizeFulfilAdapter({}, { MERCHIZE_API_BASE_URL: "https://api.supplier.test" })).toThrow(
      /MERCHIZE_API_KEY/
    )
    expect(MERCHIZE_UNVERIFIED_FIELDS).toHaveLength(0)
    expect(MERCHIZE_UNVERIFIED_COUNT).toBe(0)

    const calls: Array<{ url: string; method: string; auth: string | null; body?: unknown }> = []
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      const method = String(init?.method || "GET")
      const headers = new Headers(init?.headers)
      calls.push({
        url,
        method,
        auth: headers.get("authorization"),
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      })

      if (method === "POST" && url.endsWith("/order/external/orders/catalog")) {
        return new Response(JSON.stringify(merchizeFixtures.submitResponse), { status: 200 })
      }
      if (method === "GET" && url.includes("/order/external/orders/order-detail")) {
        return new Response(JSON.stringify(merchizeFixtures.orderDetailResponse), { status: 200 })
      }
      if (method === "GET" && url.includes("/order/external/orders/tracking")) {
        return new Response(JSON.stringify(merchizeFixtures.trackingShippedResponse), { status: 200 })
      }
      if (method === "POST" && url.endsWith("/order/external/orders/cancel")) {
        return new Response(JSON.stringify(merchizeFixtures.cancelResponse), { status: 200 })
      }
      return new Response(JSON.stringify({ error: "unexpected mock path" }), { status: 404 })
    }

    const adapter = new MerchizeFulfilAdapter(
      {
        baseUrl: "https://api.supplier.test/store-demo/bo-api",
        apiKey: "fixture_test_key_only",
        fetchImpl: mockFetch,
      },
      {}
    )

    const submitRes = await adapter.submit(makeSampleRequest())
    expect(submitRes.reference).toBe("65f1a2b3c4d5e6f708192a3b")
    expect(submitRes.dry_run).toBe(false)
    expect(calls[0].auth).toBe("Bearer fixture_test_key_only")

    const statusRes = await adapter.status(submitRes.reference, { order_number: "1042" })
    expect(statusRes.reference).toBe("MZ-ORD-20261203-0001")
    expect(statusRes.status).toBe("shipped")
    expect(statusRes.tracking_carrier).toBe("USPS")
    expect(statusRes.tracking_number).toBe("9400111899223344556677")

    const cancelRes = await adapter.cancel(statusRes.reference)
    expect(cancelRes.cancelled).toBe(true)
  })
})
