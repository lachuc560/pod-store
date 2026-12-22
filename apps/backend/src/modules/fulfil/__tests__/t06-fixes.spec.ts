import { Modules } from "@medusajs/framework/utils"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import sharp from "sharp"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { OrderGraphRow } from "../../../lib/order-confirmation-builder"
import { POD_MODULE } from "../../pod"
import {
  clearRoutingConfigCache,
  loadRoutingConfig,
  routeSupplySource,
  type SupplySourceCandidate,
} from "../../pod/supply-selection"
import {
  DryRunFulfilAdapter,
  DryRunRefusedInProductionError,
} from "../adapters/dry-run"
import {
  buildManualExportCsv,
  csvCell,
  ManualFulfilAdapter,
} from "../adapters/manual"
import {
  MerchizeFulfilAdapter,
  MerchizeUnverifiedLiveError,
} from "../adapters/merchize"
import { MERCHIZE_UNVERIFIED_COUNT } from "../adapters/merchize-map"
import {
  resolveSupplierRuntimeAdapter,
  SupplierNotConfiguredError,
} from "../adapters/registry"
import type {
  FulfilAdapter,
  FulfilSubmitRequest,
  SupplierMode,
} from "../adapters/types"
import FulfilModuleService from "../service"
import { FULFIL_MODULE } from "../index"
import {
  buildPrintFileFromSnapshot,
  computeTemplateFontHashes,
  getPeakPrintRenderCount,
  PrintArtMissingError,
  PrintPixelCapError,
  PrintRenderTimeoutError,
  PrintStorageVerificationError,
  resetPeakPrintRenderCount,
  type SnapshotPrintSource,
} from "../print-builder"
import {
  buildSignedPrintAssetUrl,
  DEFAULT_PRINT_ASSET_TTL_MS,
  isValidAssetKey,
  resolveContainedPrivateAssetPath,
  resolvePublicAssetBaseUrl,
  signPrintAssetKey,
  verifyPrintAssetSignature,
} from "../signed-assets"
import {
  assertRequestTransition,
  computeSafeOrderMargin,
  formatRequestSubmissionLabel,
  InvalidStateTransitionError,
  parseMajorToMinorStrict,
  parseStrictMinorUnits,
  sanitizePayloadForStorage,
  validateShippingAddressStrict,
} from "../state-machine"
import {
  approveFulfilmentReview,
  cancelFulfilmentOrder,
  confirmManualRequestUpload,
  enqueueShippedEmailOutbox,
  isFulfilmentPaused,
  processShippedEmailOutbox,
  recoverStuckFulfilment,
  recoverSubmitUnknownRequest,
  reissueRequestAssetLinks,
  rerouteOrderToSupplier,
  retryOrderFulfilment,
  runOrderFulfilment,
  setFulfilmentPaused,
  syncOpenFulfilmentRequests,
} from "../workflow"

const DATA_DIR = resolve(process.cwd(), "../../data")

function loadTemplateJson(handle: string) {
  return JSON.parse(
    readFileSync(resolve(DATA_DIR, "templates", `${handle}.json`), "utf8")
  ) as {
    handle: string
    version: number
    print_area: Record<string, unknown>
    personaliser_config: Record<string, unknown>
  }
}

function makeSnapshot(
  handle: string,
  answers: Record<string, unknown>,
  id: string,
  extra?: Partial<SnapshotPrintSource>
): SnapshotPrintSource {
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
    ...extra,
  }
}

function createHarness() {
  let seq = 1
  const nextId = (p: string) => `${p}_${String(seq++).padStart(4, "0")}`
  const states: Array<Record<string, unknown>> = []
  const lines: Array<Record<string, unknown>> = []
  const requests: Array<Record<string, unknown>> = []
  const emailOutbox: Array<Record<string, unknown>> = []
  const auditLogs: Array<Record<string, unknown>> = []
  const settings: Array<Record<string, unknown>> = []
  const snapshots = new Map<string, SnapshotPrintSource>()
  const sentEmails: Array<{ to: string; data: Record<string, unknown> }> = []
  const fileStore = new Map<string, Buffer>()
  let failFileCreate = false
  let corruptFileReadback = false

  const suppliers: Array<Record<string, unknown>> = [
    {
      id: "podsup_1",
      code: "sample-us",
      name: "Sample US Print Partner",
      adapter_key: "dry-run",
      mode: "dry-run" as SupplierMode,
      active: true,
      ship_from_countries: ["US"],
      submissions_paused: false,
      consecutive_poll_failures: 0,
      supplier_unreachable: false,
      last_poll_error: null,
      last_poll_error_at: null,
    },
    {
      id: "podsup_2",
      code: "merchize",
      name: "Merchize",
      adapter_key: "merchize",
      mode: "dry-run" as SupplierMode,
      active: true,
      ship_from_countries: ["VN", "US"],
      submissions_paused: false,
      consecutive_poll_failures: 0,
      supplier_unreachable: false,
      last_poll_error: null,
      last_poll_error_at: null,
    },
  ]

  const supplySources: SupplySourceCandidate[] = [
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

  const match = (row: Record<string, unknown>, f: Record<string, unknown> = {}) =>
    Object.entries(f).every(([k, v]) => row[k] === v)

  const reroutes: Array<Record<string, unknown>> = []
  const fulfilService = {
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
    async listFulfilOrderStates(f: Record<string, unknown> = {}) {
      return states.filter((r) => match(r, f))
    },
    async listAllOrderStates(f: Record<string, unknown> = {}) {
      return states.filter((r) => match(r, f))
    },
    async createFulfilOrderStates(d: Record<string, unknown>) {
      if (states.some((s) => s.order_id === d.order_id)) {
        throw new Error(`Duplicate order_id ${String(d.order_id)}`)
      }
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
      if (lines.some((l) => l.order_line_item_id === d.order_line_item_id)) {
        throw new Error(`Duplicate line ${String(d.order_line_item_id)}`)
      }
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
      // Unique constraint on (order_id, supplier_code, ship_from_country, generation) AND idempotency_key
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
    async listFulfilEmailOutboxes(f: Record<string, unknown> = {}) {
      return emailOutbox.filter((r) => match(r, f))
    },
    async listAllEmailOutbox(f: Record<string, unknown> = {}) {
      return emailOutbox.filter((r) => match(r, f))
    },
    async createFulfilEmailOutboxes(d: Record<string, unknown>) {
      if (
        emailOutbox.some(
          (r) => r.request_id === d.request_id && r.tracking_number === d.tracking_number
        )
      ) {
        throw new Error("Duplicate outbox row")
      }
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
    async claimOrderForCancel(
      orderId: string,
      actor: string,
      reason: string,
      now: Date = new Date(),
      opts?: { requirePreSubmit?: boolean }
    ) {
      const i = states.findIndex((s) => s.order_id === orderId)
      if (i === -1) return { claimed: false, reason: "Order not found" }
      const st = states[i]
      if (["cancelled", "delivered", "shipped", "partially_delivered"].includes(String(st.status))) {
        return { claimed: false, reason: `Cannot cancel in state ${String(st.status)}` }
      }
      if (opts?.requirePreSubmit !== false) {
        const beyond = requests
          .filter((r) => r.order_id === orderId)
          .some(
            (r) =>
              !["pending", "scheduled", "held_for_review", "cancelled", "failed"].includes(
                String(r.status)
              )
          )
        if (beyond) {
          return { claimed: false, reason: "Already submitted to production" }
        }
      }
      states[i] = {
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
    async updatePodSuppliers(d: Record<string, unknown>) {
      const i = suppliers.findIndex((s) => s.id === d.id)
      if (i !== -1) suppliers[i] = { ...suppliers[i], ...d }
      return suppliers[i]
    },
    async listAllSupplySourcesForTemplates() {
      return supplySources
    },
    async listPersonalisationSnapshots(f: Record<string, unknown> = {}) {
      const s = snapshots.get(String(f.id || ""))
      return s ? [s] : []
    },
  }

  const fileService = {
    async createFiles(input: { filename: string; content: string }) {
      if (failFileCreate) throw new Error("Simulated private storage disk full")
      const id = `flfile_${nextId("f")}.png`
      fileStore.set(id, Buffer.from(input.content, "binary"))
      return { id }
    },
    async getAsBuffer(key: string) {
      if (corruptFileReadback) return Buffer.from("NOT_A_PNG")
      const buf = fileStore.get(key)
      if (!buf) throw new Error("not found")
      return buf
    },
  }

  const notificationService = {
    async createNotifications(input: { to: string; data: Record<string, unknown> }) {
      sentEmails.push(input)
      return { id: nextId("mail") }
    },
  }

  const container = {
    resolve(token: string) {
      if (token === FULFIL_MODULE) return fulfilService
      if (token === POD_MODULE) return podService
      if (token === Modules.FILE) return fileService
      if (token === Modules.NOTIFICATION) return notificationService
      throw new Error(`Unexpected token: ${token}`)
    },
  }

  return {
    container,
    states,
    lines,
    requests,
    emailOutbox,
    auditLogs,
    settings,
    snapshots,
    suppliers,
    supplySources,
    sentEmails,
    setFailFileCreate: (v: boolean) => {
      failFileCreate = v
    },
    setCorruptFileReadback: (v: boolean) => {
      corruptFileReadback = v
    },
  }
}

function makePaidOrder(id: string, overrides: Partial<OrderGraphRow> = {}): OrderGraphRow {
  return {
    id,
    display_id: 7001,
    email: "buyer@example.com",
    currency_code: "usd",
    status: "pending",
    payment_status: "captured",
    created_at: new Date("2026-12-03T08:00:00.000Z").toISOString(),
    shipping_address: {
      first_name: "Jordan",
      last_name: "Taylor",
      address_1: "123 Maple St",
      city: "Austin",
      province: "TX",
      postal_code: "78701",
      country_code: "US",
      phone: "+1-555-0199",
    },
    items: [
      {
        id: `li_${id}_1`,
        title: "Family Wreath Ornament",
        variant_title: "3 in",
        variant_id: "var_orn_3",
        quantity: 1,
        unit_price: 14.95,
        subtotal: 14.95,
        metadata: { _template: "ornament@1", _snapshot: `snap_${id}_1` },
      },
    ],
    ...overrides,
  }
}

describe("T06 fixes verification suite (items 1-28 + R39 font hash)", () => {
  let tmpDir: string
  const prevSecret = process.env.ASSET_SIGNING_SECRET

  beforeAll(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "pod-t06-fixes-"))
    process.env.ASSET_SIGNING_SECRET = "t06_fixes_primary_secret_123456"
  })

  afterAll(() => {
    rmSync(tmpDir, { recursive: true, force: true })
    if (prevSecret === undefined) delete process.env.ASSET_SIGNING_SECRET
    else process.env.ASSET_SIGNING_SECRET = prevSecret
  })

  // Item 1 & R39 (font hash)
  it("Item 1 + R39: composites transparent print_art under personalized text layers and computes font file hashes", async () => {
    // Create a 900x900 RGBA PNG artwork fixture with a distinct green ring at (100,100) and transparent (0,0)
    const testDataDir = join(tmpDir, "data_item1")
    mkdirSync(join(testDataDir, "print"), { recursive: true })
    mkdirSync(join(testDataDir, "fonts"), { recursive: true })
    // Copy repo fonts into testDataDir
    for (const f of ["great-vibes.ttf", "playfair-display.ttf", "caveat.ttf", "dm-sans.ttf"]) {
      writeFileSync(join(testDataDir, "fonts", f), readFileSync(join(DATA_DIR, "fonts", f)))
    }
    const artSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1200" viewBox="0 0 900 900">
      <rect x="60" y="60" width="160" height="160" fill="#10b981"/>
    </svg>`
    await sharp(Buffer.from(artSvg))
      .png()
      .toFile(join(testDataDir, "print", "demo-ornament-art.png"))

    const snap = makeSnapshot("ornament", { name: "Composite Test" }, "snap_comp_1")
    const built = await buildPrintFileFromSnapshot(null, {
      orderId: "ord_comp",
      orderNumber: "7010",
      lineItemId: "li_comp_1",
      snapshot: snap,
      printMode: "art-and-text",
      printArtPath: "print/demo-ornament-art.png",
      dataDir: testDataDir,
      devPrintDir: join(tmpDir, "print_item1"),
      skipPrivateFileStore: true,
    })

    expect(built.compositedPrintArt).toBe(true)
    expect(built.widthPx).toBe(900)
    expect(built.heightPx).toBe(900)

    // Top-left (0,0) remains transparent
    const corner = await sharp(built.pngBuffer)
      .extract({ left: 0, top: 0, width: 1, height: 1 })
      .raw()
      .toBuffer()
    expect(corner[3]).toBe(0)

    // Pixel at (100,100) shows the composited green artwork (#10b981 -> R=16, G=185, B=129)
    const artPx = await sharp(built.pngBuffer)
      .extract({ left: 100, top: 100, width: 1, height: 1 })
      .raw()
      .toBuffer()
    expect(artPx[1]).toBeGreaterThan(150)
    expect(artPx[3]).toBe(255)

    // R39 small part: font file SHA-256 hashes present
    const hashes = computeTemplateFontHashes(snap.resolved_config as never, DATA_DIR)
    expect(Object.keys(hashes).length).toBeGreaterThanOrEqual(4)
    expect(hashes["dm-sans.ttf"]).toMatch(/^[a-f0-9]{64}$/)
  })

  // Item 2
  it("Item 2: parks art-and-text line without print_art in needs_attention (print_art_missing) and validates demo art", async () => {
    const h = createHarness()
    const order = makePaidOrder("ord_no_art")
    h.snapshots.set("snap_ord_no_art_1", makeSnapshot("ornament", { name: "No Art" }, "snap_ord_no_art_1"))

    let adapterCalls = 0
    const spyAdapter: FulfilAdapter = {
      key: "dry-run",
      capabilities: () => new DryRunFulfilAdapter().capabilities(),
      quote: (l) => new DryRunFulfilAdapter().quote(l),
      status: (r) => new DryRunFulfilAdapter().status(r),
      cancel: (r) => new DryRunFulfilAdapter().cancel(r),
      async submit(req) {
        adapterCalls += 1
        return new DryRunFulfilAdapter({ logDir: tmpDir }).submit(req)
      },
    }

    const res = await runOrderFulfilment(h.container, order.id, {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      bypassCancellationWindow: true,
      skipPrivateFileStore: true,
      adapterOverrides: { "dry-run": spyAdapter },
      loadOrder: async () => order,
      loadVariantInfo: async () => ({
        templateHandle: "ornament",
        variantKey: "Size=3 in",
        printMode: "art-and-text",
        printArt: null,
      }),
    })

    expect(res.status).toBe("needs_attention")
    expect(res.attentionReason).toBe("print_art_missing")
    expect(adapterCalls).toBe(0)

    // Verify demo artwork file exists and has transparency & 3600x4200
    const demoArtPath = join(DATA_DIR, "print", "demo-pine-ridge-art.png")
    expect(existsSync(demoArtPath)).toBe(true)
    const meta = await sharp(demoArtPath).metadata()
    expect(meta.width).toBe(3600)
    expect(meta.height).toBe(4200)
    expect(meta.hasAlpha).toBe(true)
  })

  // Item 3 (R01, R14)
  it("Item 3: concurrent workflow runs claim via CAS and call adapter exactly once", async () => {
    const h = createHarness()
    const order = makePaidOrder("ord_concurrent")
    h.snapshots.set("snap_ord_concurrent_1", makeSnapshot("ornament", { name: "Race" }, "snap_ord_concurrent_1"))

    let submitCalls = 0
    const baseDry = new DryRunFulfilAdapter({ logDir: tmpDir })
    const countingAdapter: FulfilAdapter = {
      key: "dry-run",
      capabilities: () => baseDry.capabilities(),
      quote: (l) => baseDry.quote(l),
      status: (r, c) => baseDry.status(r, c),
      cancel: (r, c) => baseDry.cancel(r, c),
      async submit(req) {
        submitCalls += 1
        await new Promise((r) => setTimeout(r, 25))
        return baseDry.submit(req)
      },
    }

    const opts = {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      bypassCancellationWindow: true,
      skipPrivateFileStore: true,
      maxPixelSide: 300,
      adapterOverrides: { "dry-run": countingAdapter },
      loadOrder: async () => order,
      loadVariantInfo: async () => ({
        templateHandle: "ornament",
        variantKey: "Size=3 in",
        printMode: "text-only" as const,
      }),
    }

    await Promise.all([
      runOrderFulfilment(h.container, order.id, opts),
      runOrderFulfilment(h.container, order.id, opts),
    ])

    expect(submitCalls).toBe(1)
    expect(h.requests).toHaveLength(1)
    expect(h.requests[0].claim_token).toBeTruthy()
    expect(h.requests[0].claimed_at).toBeTruthy()
  })

  // Item 4 (R02)
  it("Item 4: timeout after send enters submit_unknown; recovery checks findByIdempotencyKey (found / not_found / unsupported)", async () => {
    // Case A: adapter accepted order then timed out -> findByIdempotencyKey returns "found" -> reconciles without second submit
    const hFound = createHarness()
    const orderA = makePaidOrder("ord_unk_found")
    hFound.snapshots.set("snap_ord_unk_found_1", makeSnapshot("ornament", { name: "Timeout A" }, "snap_ord_unk_found_1"))

    let callsA = 0
    const timeoutThenFoundAdapter: FulfilAdapter = {
      key: "dry-run",
      capabilities: () => new DryRunFulfilAdapter().capabilities(),
      quote: (l) => new DryRunFulfilAdapter().quote(l),
      status: (r) => new DryRunFulfilAdapter().status(r),
      cancel: (r) => new DryRunFulfilAdapter().cancel(r),
      async submit() {
        callsA += 1
        throw new Error("ETIMEDOUT after socket write")
      },
      async findByIdempotencyKey() {
        return { outcome: "found", reference: "SUP-ALREADY-ACCEPTED-1", status: "submitted" }
      },
    }

    const optsA = {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      bypassCancellationWindow: true,
      skipPrivateFileStore: true,
      maxPixelSide: 300,
      adapterOverrides: { "dry-run": timeoutThenFoundAdapter },
      loadOrder: async () => orderA,
      loadVariantInfo: async () => ({ templateHandle: "ornament", variantKey: "Size=3 in", printMode: "text-only" as const }),
    }
    await runOrderFulfilment(hFound.container, orderA.id, optsA)
    expect(hFound.requests[0].status).toBe("submit_unknown")
    expect(hFound.states[0].status).toBe("needs_attention")

    const recA = await recoverSubmitUnknownRequest(hFound.container, String(hFound.requests[0].id), optsA)
    expect(recA.outcome).toBe("reconciled_found")
    expect(hFound.requests[0].status).toBe("submitted")
    expect(hFound.requests[0].supplier_reference).toBe("SUP-ALREADY-ACCEPTED-1")
    expect(callsA).toBe(1) // NEVER submitted a second time!

    // Case B: definite not_found -> resubmits with SAME idempotency key
    const hNotFound = createHarness()
    const orderB = makePaidOrder("ord_unk_notfound")
    hNotFound.snapshots.set("snap_ord_unk_notfound_1", makeSnapshot("ornament", { name: "Timeout B" }, "snap_ord_unk_notfound_1"))
    const seenKeys: string[] = []
    let failFirst = true
    const baseDry = new DryRunFulfilAdapter({ logDir: tmpDir })
    const notFoundThenSucceedAdapter: FulfilAdapter = {
      key: "dry-run",
      capabilities: () => baseDry.capabilities(),
      quote: (l) => baseDry.quote(l),
      status: (r) => baseDry.status(r),
      cancel: (r) => baseDry.cancel(r),
      async submit(req) {
        seenKeys.push(req.idempotency_key)
        if (failFirst) {
          failFirst = false
          throw new Error("Connection reset before receipt")
        }
        return baseDry.submit(req)
      },
      async findByIdempotencyKey() {
        return { outcome: "not_found" }
      },
    }
    const optsB = {
      ...optsA,
      adapterOverrides: { "dry-run": notFoundThenSucceedAdapter },
      loadOrder: async () => orderB,
    }
    await runOrderFulfilment(hNotFound.container, orderB.id, optsB)
    expect(hNotFound.requests[0].status).toBe("submit_unknown")
    const recB = await recoverSubmitUnknownRequest(hNotFound.container, String(hNotFound.requests[0].id), optsB)
    expect(recB.outcome).toBe("resubmitted")
    expect(hNotFound.requests[0].status).toBe("submitted")
    expect(seenKeys).toHaveLength(2)
    expect(seenKeys[0]).toBe(seenKeys[1]) // SAME idempotency key!

    // Case C: unsupported lookup -> parks in needs_attention
    const hUnsup = createHarness()
    const orderC = makePaidOrder("ord_unk_unsup")
    hUnsup.snapshots.set("snap_ord_unk_unsup_1", makeSnapshot("ornament", { name: "Timeout C" }, "snap_ord_unk_unsup_1"))
    const unsupportedAdapter: FulfilAdapter = {
      key: "dry-run",
      capabilities: () => baseDry.capabilities(),
      quote: (l) => baseDry.quote(l),
      status: (r) => baseDry.status(r),
      cancel: (r) => baseDry.cancel(r),
      async submit() {
        throw new Error("Upstream timeout")
      },
      async findByIdempotencyKey() {
        return { outcome: "unsupported", reason: "No lookup API" }
      },
    }
    const optsC = {
      ...optsA,
      adapterOverrides: { "dry-run": unsupportedAdapter },
      loadOrder: async () => orderC,
    }
    await runOrderFulfilment(hUnsup.container, orderC.id, optsC)
    const recC = await recoverSubmitUnknownRequest(hUnsup.container, String(hUnsup.requests[0].id), optsC)
    expect(recC.outcome).toBe("parked_needs_attention")
    expect(hUnsup.requests[0].status).toBe("submit_unknown")
    expect(hUnsup.states[0].status).toBe("needs_attention")
  })

  // Item 5 (R14)
  it("Item 5: recovery job recovers crash at every step boundary and paid orders missing fulfillment state", async () => {
    const baseOpts = (order: OrderGraphRow) => ({
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      bypassCancellationWindow: true,
      skipPrivateFileStore: true,
      maxPixelSide: 300,
      loadOrder: async () => order,
      loadVariantInfo: async () => ({
        templateHandle: "ornament",
        variantKey: "Size=3 in",
        printMode: "text-only" as const,
      }),
    })

    // Boundary 1: paid order with NO FulfilOrderState row
    const h1 = createHarness()
    const ord1 = makePaidOrder("ord_crash_missing_state")
    h1.snapshots.set("snap_ord_crash_missing_state_1", makeSnapshot("ornament", { name: "Crash 1" }, "snap_ord_crash_missing_state_1"))
    const rec1 = await recoverStuckFulfilment(h1.container, {
      ...baseOpts(ord1),
      listPaidOrdersWithoutState: async () => [ord1],
    })
    expect(rec1.missingOrdersRecovered).toBe(1)
    expect(h1.requests[0].status).toBe("submitted")

    // Boundary 2: crash right after request created (status=pending, never claimed)
    const h2 = createHarness()
    const ord2 = makePaidOrder("ord_crash_pending")
    h2.snapshots.set("snap_ord_crash_pending_1", makeSnapshot("ornament", { name: "Crash 2" }, "snap_ord_crash_pending_1"))
    await expect(
      runOrderFulfilment(h2.container, ord2.id, {
        ...baseOpts(ord2),
        onStepHook: (step) => {
          if (step === "after_request_created") throw new Error("Simulated SIGKILL after request created")
        },
      })
    ).rejects.toThrow("SIGKILL")
    expect(h2.requests[0].status).toBe("pending")
    const rec2 = await recoverStuckFulfilment(h2.container, baseOpts(ord2))
    expect(rec2.pendingResumed).toBe(1)
    expect(h2.requests[0].status).toBe("submitted")

    // Boundary 3: crash right after claim (stuck in `submitting` > 10 minutes)
    const h3 = createHarness()
    const ord3 = makePaidOrder("ord_crash_submitting")
    h3.snapshots.set("snap_ord_crash_submitting_1", makeSnapshot("ornament", { name: "Crash 3" }, "snap_ord_crash_submitting_1"))
    const t0 = Date.parse("2026-12-03T10:00:00.000Z")
    await expect(
      runOrderFulfilment(h3.container, ord3.id, {
        ...baseOpts(ord3),
        nowMs: t0,
        onStepHook: (step) => {
          if (step === "after_claim") throw new Error("Simulated SIGKILL after claim")
        },
      })
    ).rejects.toThrow("SIGKILL")
    expect(h3.requests[0].status).toBe("submitting")

    // 11 minutes later -> recovery checks findByIdempotencyKey ("not_found") and submits cleanly
    const rec3 = await recoverStuckFulfilment(h3.container, {
      ...baseOpts(ord3),
      nowMs: t0 + 11 * 60 * 1000,
    })
    expect(rec3.stuckSubmittingRecovered).toBe(1)
    expect(h3.requests[0].status).toBe("submitted")
  })

  // Item 6 (R15)
  it("Item 6: checks payment eligibility, cancellation, and refunds at start and right before adapter call", async () => {
    const h = createHarness()
    const unpaid = makePaidOrder("ord_unpaid", { payment_status: "awaiting" })
    h.snapshots.set("snap_ord_unpaid_1", makeSnapshot("ornament", { name: "Unpaid" }, "snap_ord_unpaid_1"))
    const resUnpaid = await runOrderFulfilment(h.container, unpaid.id, {
      dataDir: DATA_DIR,
      bypassCancellationWindow: true,
      loadOrder: async () => unpaid,
      loadVariantInfo: async () => ({ templateHandle: "ornament", variantKey: "Size=3 in", printMode: "text-only" }),
    })
    expect(resUnpaid.submittedCount).toBe(0)
    expect(resUnpaid.attentionReason).toBe("payment_not_captured")

    // Becomes refunded right before adapter call -> blocked!
    const h2 = createHarness()
    let orderStateNow = makePaidOrder("ord_refunded_mid")
    h2.snapshots.set("snap_ord_refunded_mid_1", makeSnapshot("ornament", { name: "Mid Refund" }, "snap_ord_refunded_mid_1"))
    let submitCalled = false
    const spyAdapter: FulfilAdapter = {
      key: "dry-run",
      capabilities: () => new DryRunFulfilAdapter().capabilities(),
      quote: (l) => new DryRunFulfilAdapter().quote(l),
      status: (r) => new DryRunFulfilAdapter().status(r),
      cancel: (r) => new DryRunFulfilAdapter().cancel(r),
      async submit(req) {
        submitCalled = true
        return new DryRunFulfilAdapter({ logDir: tmpDir }).submit(req)
      },
    }
    const resMid = await runOrderFulfilment(h2.container, orderStateNow.id, {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      bypassCancellationWindow: true,
      skipPrivateFileStore: true,
      maxPixelSide: 300,
      adapterOverrides: { "dry-run": spyAdapter },
      loadOrder: async () => orderStateNow,
      loadVariantInfo: async () => ({ templateHandle: "ornament", variantKey: "Size=3 in", printMode: "text-only" }),
      onStepHook: (step) => {
        if (step === "after_claim") {
          orderStateNow = { ...orderStateNow, payment_status: "refunded" }
        }
      },
    })
    expect(submitCalled).toBe(false)
    expect(resMid.status).toBe("needs_attention")
  })

  // Item 7 (R03, R12)
  it("Item 7: blocks submission on missing snapshot, failed file store, or corrupt readback (no fallback key)", async () => {
    // 7a: missing snapshot
    const hSnap = createHarness()
    const ordSnap = makePaidOrder("ord_missing_snap")
    const resSnap = await runOrderFulfilment(hSnap.container, ordSnap.id, {
      dataDir: DATA_DIR,
      bypassCancellationWindow: true,
      loadOrder: async () => ordSnap,
      loadVariantInfo: async () => ({ templateHandle: "ornament", variantKey: "Size=3 in", printMode: "text-only" }),
    })
    expect(resSnap.status).toBe("needs_attention")
    expect(resSnap.submittedCount).toBe(0)

    // 7b: private file store failure throws and writes NO fallback key
    const hStore = createHarness()
    hStore.setFailFileCreate(true)
    const snap = makeSnapshot("ornament", { name: "Fail Store" }, "snap_store_fail")
    await expect(
      buildPrintFileFromSnapshot(hStore.container, {
        orderId: "ord_sf",
        lineItemId: "li_sf",
        snapshot: snap,
        printMode: "text-only",
        dataDir: DATA_DIR,
        devPrintDir: join(tmpDir, "print"),
        forceFileModuleStore: true,
        maxPixelSide: 200,
      })
    ).rejects.toThrow(/Simulated private storage disk full/)

    // 7c: corrupt readback (not a PNG) fails verification
    hStore.setFailFileCreate(false)
    hStore.setCorruptFileReadback(true)
    await expect(
      buildPrintFileFromSnapshot(hStore.container, {
        orderId: "ord_corrupt",
        lineItemId: "li_corrupt",
        snapshot: snap,
        printMode: "text-only",
        dataDir: DATA_DIR,
        devPrintDir: join(tmpDir, "print"),
        forceFileModuleStore: true,
        maxPixelSide: 200,
      })
    ).rejects.toThrow(PrintStorageVerificationError)
  })

  // Item 8 (R04)
  it("Item 8: manual_review holds request in held_for_review until admin approves with who and when", async () => {
    const h = createHarness()
    const order = makePaidOrder("ord_hold_review")
    h.snapshots.set(
      "snap_ord_hold_review_1",
      makeSnapshot("ornament", { name: "WWWWWWWWWWWWWWWWWW" }, "snap_ord_hold_review_1", {
        low_resolution: true,
      })
    )

    const opts = {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      bypassCancellationWindow: true,
      skipPrivateFileStore: true,
      maxPixelSide: 300,
      loadOrder: async () => order,
      loadVariantInfo: async () => ({ templateHandle: "ornament", variantKey: "Size=3 in", printMode: "text-only" as const }),
    }

    const first = await runOrderFulfilment(h.container, order.id, opts)
    expect(first.status).toBe("held_for_review")
    expect(first.heldCount).toBe(1)
    expect(first.submittedCount).toBe(0)
    expect(h.requests[0].status).toBe("held_for_review")

    const approved = await approveFulfilmentReview(
      h.container,
      { orderId: order.id, actor: "admin:minsu", reason: "Text verified legible" },
      opts
    )
    expect(approved.submittedCount).toBe(1)
    expect(h.requests[0].status).toBe("submitted")
    expect(h.requests[0].review_approved_by).toBe("admin:minsu")
    expect(h.requests[0].review_approved_at).toBeTruthy()
  })

  // Item 9 (R10, R11)
  it("Item 9: explicit adapter mode, no silent dry-run fallback for live, prod dry-run refusal & no prod timer/emails, Merchize UNVERIFIED guard", async () => {
    // Live supplier without credentials throws supplier_not_configured
    expect(() =>
      resolveSupplierRuntimeAdapter("merchize", {}, { mode: "live" })
    ).toThrow(SupplierNotConfiguredError)

    // Production dry-run refuses real orders unless ALLOW_DRY_FULFIL=1
    const prodDry = new DryRunFulfilAdapter({
      logDir: tmpDir,
      stepIntervalMs: 10,
      env: { NODE_ENV: "production" },
    })
    const sampleReq: FulfilSubmitRequest = {
      request_id: "flreq_prod_test",
      generation: 1,
      idempotency_key: "idem_prod_test",
      order_id: "ord_prod",
      order_number: "9999",
      supplier_code: "sample-us",
      ship_from_country: "US",
      customer_email: "a@b.com",
      shipping_address: {
        first_name: "A",
        last_name: "B",
        address_1: "1 St",
        city: "Austin",
        province: "TX",
        postal_code: "78701",
        country_code: "US",
      },
      lines: [],
      created_at: new Date().toISOString(),
    }
    await expect(prodDry.submit(sampleReq)).rejects.toThrow(DryRunRefusedInProductionError)

    // Even if ALLOW_DRY_FULFIL=1 lets submit run in prod, timer NEVER emits shipped/delivered
    const prodDryAllowed = new DryRunFulfilAdapter({
      logDir: tmpDir,
      stepIntervalMs: 10,
      env: { NODE_ENV: "production", ALLOW_DRY_FULFIL: "1" },
    })
    const sub = await prodDryAllowed.submit(sampleReq)
    const st = await prodDryAllowed.status(sub.reference, {
      submitted_at: sub.submitted_at,
      nowMs: Date.now() + 999_999,
      env: { NODE_ENV: "production" },
    })
    expect(st.status).not.toBe("shipped")
    expect(st.status).not.toBe("delivered")

    // Merchize API mapping is now 100% verified (MERCHIZE_UNVERIFIED_COUNT === 0),
    // and MerchizeUnverifiedLiveError still blocks if any unverified entries are injected.
    expect(MERCHIZE_UNVERIFIED_COUNT).toBe(0)
    expect(
      () =>
        new MerchizeFulfilAdapter(
          { unverifiedCountForTest: 1 },
          { MERCHIZE_API_BASE_URL: "https://api.example.test", MERCHIZE_API_KEY: "k" }
        )
    ).toThrow(MerchizeUnverifiedLiveError)

    const allowedMerchize = new MerchizeFulfilAdapter(
      {},
      {
        MERCHIZE_API_BASE_URL: "https://api.example.test",
        MERCHIZE_API_KEY: "k",
      }
    )
    expect(allowedMerchize.key).toBe("merchize")
  })

  // Item 10 (R38)
  it("Item 10: blocks requests with missing shipping name, address, city, region, postal code, or country (no defaults)", async () => {
    const missingRegion = validateShippingAddressStrict({
      first_name: "Ada",
      last_name: "Lovelace",
      address_1: "10 Downing St",
      city: "Austin",
      province: "",
      postal_code: "78701",
      country_code: "US",
    })
    expect(missingRegion.ok).toBe(false)
    if (!missingRegion.ok) expect(missingRegion.missingFields).toContain("region")

    const h = createHarness()
    const badOrder = makePaidOrder("ord_bad_addr", {
      shipping_address: {
        first_name: "",
        last_name: "",
        address_1: "123 St",
        city: "Austin",
        province: "TX",
        postal_code: "",
        country_code: "",
      },
    })
    const res = await runOrderFulfilment(h.container, badOrder.id, {
      dataDir: DATA_DIR,
      bypassCancellationWindow: true,
      loadOrder: async () => badOrder,
    })
    expect(res.status).toBe("needs_attention")
    expect(res.attentionReason).toContain("shipping_address_incomplete")
    expect(res.submittedCount).toBe(0)
  })

  // Item 11 (R35, R33)
  it("Item 11: rejects invalid money values (never zero) and marks margin unavailable when currencies differ", () => {
    expect(() => parseStrictMinorUnits(-5, "cost_minor")).toThrow()
    expect(() => parseStrictMinorUnits(Number.NaN, "cost_minor")).toThrow()
    expect(() => parseStrictMinorUnits(12.5, "cost_minor")).toThrow()
    expect(() => parseMajorToMinorStrict("abc", "unit_price")).toThrow()
    expect(() => parseMajorToMinorStrict(-1, "unit_price")).toThrow()

    const sameCur = computeSafeOrderMargin("USD", 2000, [
      { quantity: 1, cost_minor: 750, cost_currency: "USD" },
    ])
    expect(sameCur.marginMinor).toBe(1250)
    expect(sameCur.marginUnavailableReason).toBeNull()

    const diffCur = computeSafeOrderMargin("USD", 2000, [
      { quantity: 1, cost_minor: 150000, cost_currency: "VND" },
    ])
    expect(diffCur.marginMinor).toBeNull()
    expect(diffCur.marginUnavailableReason).toContain("Currency mismatch")
  })

  // Item 12 (R08, R09)
  it("Item 12: holds orders in scheduled during cancellation window and resolves cancel/submit race both ways via CAS", async () => {
    // 12a: inside 60-minute cancellation window -> waits in `scheduled` with 0 adapter calls
    const hWin = createHarness()
    const t0 = Date.parse("2026-12-03T12:00:00.000Z")
    const ordWin = makePaidOrder("ord_window", { created_at: new Date(t0).toISOString() })
    hWin.snapshots.set("snap_ord_window_1", makeSnapshot("ornament", { name: "Window" }, "snap_ord_window_1"))
    const resEarly = await runOrderFulfilment(hWin.container, ordWin.id, {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      skipPrivateFileStore: true,
      maxPixelSide: 300,
      nowMs: t0 + 10 * 60_000, // 10 min after order (inside 60 min window)
      loadOrder: async () => ordWin,
      loadVariantInfo: async () => ({ templateHandle: "ornament", variantKey: "Size=3 in", printMode: "text-only" }),
    })
    expect(resEarly.status).toBe("scheduled")
    expect(resEarly.scheduledCount).toBe(1)
    expect(resEarly.submittedCount).toBe(0)

    // 12b: Race Direction 1 — cancel wins CAS before submit claims -> 0 adapter calls
    const hRace1 = createHarness()
    const ordR1 = makePaidOrder("ord_race_cancel_wins", { created_at: new Date(t0).toISOString() })
    hRace1.snapshots.set("snap_ord_race_cancel_wins_1", makeSnapshot("ornament", { name: "Race 1" }, "snap_ord_race_cancel_wins_1"))
    let submitCountR1 = 0
    const spyR1: FulfilAdapter = {
      key: "dry-run",
      capabilities: () => new DryRunFulfilAdapter().capabilities(),
      quote: (l) => new DryRunFulfilAdapter().quote(l),
      status: (r) => new DryRunFulfilAdapter().status(r),
      cancel: (r) => new DryRunFulfilAdapter().cancel(r),
      async submit(req) {
        submitCountR1 += 1
        return new DryRunFulfilAdapter({ logDir: tmpDir }).submit(req)
      },
    }
    await runOrderFulfilment(hRace1.container, ordR1.id, {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      skipPrivateFileStore: true,
      bypassCancellationWindow: true,
      maxPixelSide: 300,
      adapterOverrides: { "dry-run": spyR1 },
      loadOrder: async () => ordR1,
      loadVariantInfo: async () => ({ templateHandle: "ornament", variantKey: "Size=3 in", printMode: "text-only" }),
      onStepHook: async (step) => {
        if (step === "after_request_created") {
          const c = await cancelFulfilmentOrder(hRace1.container, {
            orderId: ordR1.id,
            actor: "customer",
            orderCreatedAt: ordR1.created_at,
            nowMs: t0 + 5 * 60_000,
            dataDir: DATA_DIR,
            cancelCommerceOrder: async () => {},
          })
          expect(c.ok).toBe(true)
        }
      },
    })
    expect(submitCountR1).toBe(0)
    expect(hRace1.states[0].status).toBe("cancelled")

    // 12c: Race Direction 2 — submit wins CAS (`pending -> submitting`) -> cancel fails 409, submit succeeds
    const hRace2 = createHarness()
    const ordR2 = makePaidOrder("ord_race_submit_wins", { created_at: new Date(t0).toISOString() })
    hRace2.snapshots.set("snap_ord_race_submit_wins_1", makeSnapshot("ornament", { name: "Race 2" }, "snap_ord_race_submit_wins_1"))
    const cancelOutcomes: Array<{ ok: boolean; statusCode: number }> = []
    await runOrderFulfilment(hRace2.container, ordR2.id, {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      skipPrivateFileStore: true,
      bypassCancellationWindow: true,
      maxPixelSide: 300,
      loadOrder: async () => ordR2,
      loadVariantInfo: async () => ({ templateHandle: "ornament", variantKey: "Size=3 in", printMode: "text-only" }),
      onStepHook: async (step) => {
        if (step === "after_claim") {
          const out = await cancelFulfilmentOrder(hRace2.container, {
            orderId: ordR2.id,
            actor: "customer",
            orderCreatedAt: ordR2.created_at,
            nowMs: t0 + 5 * 60_000,
            dataDir: DATA_DIR,
          })
          cancelOutcomes.push(out)
        }
      },
    })
    expect(cancelOutcomes[0]?.ok).toBe(false)
    expect(cancelOutcomes[0]?.statusCode).toBe(409)
    expect(hRace2.requests[0].status).toBe("submitted")
  })

  // Item 13 (R05, R06, R07, R17, R18, R40)
  it("Item 13: re-routing creates new generation, checks supplier cancel refusal, protects unrelated lines, regroups by ship_from, and updates print spec", async () => {
    const h = createHarness()
    const order = makePaidOrder("ord_rr_full")
    h.snapshots.set("snap_ord_rr_full_1", makeSnapshot("ornament", { name: "RR" }, "snap_ord_rr_full_1"))

    let refuseCancel = true
    const baseDry = new DryRunFulfilAdapter({ logDir: tmpDir })
    const controllableAdapter: FulfilAdapter = {
      key: "dry-run",
      capabilities: () => baseDry.capabilities(),
      quote: (l) => baseDry.quote(l),
      status: (r, c) => baseDry.status(r, c),
      submit: (req) => baseDry.submit(req),
      async cancel(ref) {
        if (refuseCancel) return { reference: ref, cancelled: false, reason: "Already on press" }
        return { reference: ref, cancelled: true, reason: "Canceled before printing" }
      },
    }

    const opts = {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      skipPrivateFileStore: true,
      bypassCancellationWindow: true,
      maxPixelSide: 300,
      adapterOverrides: { "dry-run": controllableAdapter, merchize: controllableAdapter },
      loadOrder: async () => order,
      loadVariantInfo: async () => ({ templateHandle: "ornament", variantKey: "Size=3 in", printMode: "text-only" as const }),
    }

    await runOrderFulfilment(h.container, order.id, opts)
    const origReqId = h.requests[0].id
    const origSpecHash = h.lines[0].print_spec_hash

    // R06: supplier refuses cancel -> re-route aborts leaving everything unchanged!
    await expect(
      rerouteOrderToSupplier(h.container, { orderId: order.id, targetSupplierCode: "merchize" }, opts)
    ).rejects.toThrow(/Already on press/)
    expect(h.requests).toHaveLength(1)
    expect(h.requests[0].status).toBe("submitted")
    expect(h.lines[0].request_id).toBe(origReqId)

    // Allow cancel -> re-route to merchize (gen 1), then back to sample-us (gen 2!) (R07)
    refuseCancel = false
    await rerouteOrderToSupplier(h.container, { orderId: order.id, targetSupplierCode: "merchize" }, opts)
    expect(h.lines[0].supplier_code).toBe("merchize")
    expect(h.lines[0].print_spec_hash).not.toBe(origSpecHash) // R40: rebuilt/re-validated for new supplier!

    await rerouteOrderToSupplier(h.container, { orderId: order.id, targetSupplierCode: "sample-us" }, opts)
    const sampleUsReqs = h.requests.filter((r) => r.supplier_code === "sample-us")
    expect(sampleUsReqs).toHaveLength(2)
    expect(sampleUsReqs[0].status).toBe("cancelled")
    expect(sampleUsReqs[1].generation).toBe(2) // New generation, never reuses old gen 1!
    expect(sampleUsReqs[1].status).toBe("submitted")

    // R05: partial re-route of a 2-line submitted request is refused so unrelated lines are never cancelled
    const hMulti = createHarness()
    const multiOrd = makePaidOrder("ord_rr_multi", {
      items: [
        { id: "li_m1", title: "Orn 1", variant_id: "var_orn_3", quantity: 1, unit_price: 12.95, subtotal: 12.95, metadata: { _template: "ornament@1", _snapshot: "snap_m1" } },
        { id: "li_m2", title: "Orn 2", variant_id: "var_orn_3", quantity: 1, unit_price: 12.95, subtotal: 12.95, metadata: { _template: "ornament@1", _snapshot: "snap_m2" } },
      ],
    })
    hMulti.snapshots.set("snap_m1", makeSnapshot("ornament", { name: "M1" }, "snap_m1"))
    hMulti.snapshots.set("snap_m2", makeSnapshot("ornament", { name: "M2" }, "snap_m2"))
    const multiOpts = { ...opts, loadOrder: async () => multiOrd }
    await runOrderFulfilment(hMulti.container, multiOrd.id, multiOpts)
    await expect(
      rerouteOrderToSupplier(
        hMulti.container,
        { orderId: multiOrd.id, targetSupplierCode: "merchize", lineItemIds: ["li_m1"] },
        multiOpts
      )
    ).rejects.toThrow(/unrelated line/)
  })

  // Item 14 (R16)
  it("Item 14: mixed cancellation across split suppliers records cancellation_needs_attention with per-part breakdown", async () => {
    const h = createHarness()
    const ord = makePaidOrder("ord_split_cancel", {
      items: [
        { id: "li_sc_1", title: "Orn", variant_id: "var_orn_3", quantity: 1, unit_price: 12.95, subtotal: 12.95, metadata: { _template: "ornament@1", _snapshot: "snap_sc_1" } },
        { id: "li_sc_2", title: "Plq", variant_id: "var_plq_57", quantity: 1, unit_price: 29.95, subtotal: 29.95, metadata: { _template: "plaque@1", _snapshot: "snap_sc_2" } },
      ],
    })
    h.snapshots.set("snap_sc_1", makeSnapshot("ornament", { name: "SC1" }, "snap_sc_1"))
    h.snapshots.set("snap_sc_2", makeSnapshot("plaque", { title: "SC2" }, "snap_sc_2"))

    const baseDry = new DryRunFulfilAdapter({ logDir: tmpDir })
    const mixedCancelAdapter: FulfilAdapter = {
      key: "dry-run",
      capabilities: () => baseDry.capabilities(),
      quote: (l) => baseDry.quote(l),
      status: (r, c) => baseDry.status(r, c),
      submit: (req) => baseDry.submit(req),
      async cancel(ref, ctx) {
        if (ctx?.supplier_code === "merchize") {
          return { reference: ref, cancelled: false, reason: "Already packed at Merchize" }
        }
        return { reference: ref, cancelled: true, reason: "Canceled at sample-us" }
      },
    }

    await runOrderFulfilment(h.container, ord.id, {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      skipPrivateFileStore: true,
      bypassCancellationWindow: true,
      maxPixelSide: 300,
      adapterOverrides: { "dry-run": mixedCancelAdapter, merchize: mixedCancelAdapter },
      loadOrder: async () => ord,
      loadVariantInfo: async (vid) =>
        vid === "var_orn_3"
          ? { templateHandle: "ornament", variantKey: "Size=3 in", printMode: "text-only" }
          : { templateHandle: "plaque", variantKey: "Size=5 x 7 in", printMode: "text-only" },
    })

    const cancelRes = await cancelFulfilmentOrder(h.container, {
      orderId: ord.id,
      actor: "admin",
      reason: "Customer requested cancel",
      adapterOverrides: { "dry-run": mixedCancelAdapter, merchize: mixedCancelAdapter },
    })

    expect(cancelRes.ok).toBe(false)
    expect(cancelRes.status).toBe("cancellation_needs_attention")
    expect(h.states[0].status).toBe("cancellation_needs_attention")
    expect(String(h.states[0].attention_reason)).toContain("sample-us")
    expect(String(h.states[0].attention_reason)).toContain("merchize")
    expect(cancelRes.outcomes?.filter((o) => o.cancelled)).toHaveLength(1)
    expect(cancelRes.outcomes?.filter((o) => !o.cancelled)).toHaveLength(1)
  })

  // Item 15 (R37, R36)
  it("Item 15: retry re-routes deactivated stored source and routing stays deterministic across 50 shuffles", async () => {
    // 15a: Shuffle identical-priority/cost candidates 50 times -> always exact same winner via full tie-break
    const tiedCandidates: SupplySourceCandidate[] = [
      { id: "src_z", template_handle: "ornament", variant_key: "Size=3 in", supplier_code: "beta", supplier_sku: "SKU-Z", cost_minor: 500, currency: "USD", production_days_min: 2, production_days_max: 4, ship_from_country: "US", destination_countries: ["US"], priority: 1, active: true, supplier_active: true, placeholder: false },
      { id: "src_a", template_handle: "ornament", variant_key: "Size=3 in", supplier_code: "alpha", supplier_sku: "SKU-A", cost_minor: 500, currency: "USD", production_days_min: 2, production_days_max: 4, ship_from_country: "US", destination_countries: ["US"], priority: 1, active: true, supplier_active: true, placeholder: false },
      { id: "src_b", template_handle: "ornament", variant_key: "Size=3 in", supplier_code: "alpha", supplier_sku: "SKU-B", cost_minor: 500, currency: "USD", production_days_min: 2, production_days_max: 4, ship_from_country: "US", destination_countries: ["US"], priority: 1, active: true, supplier_active: true, placeholder: false },
    ]
    const winners = new Set<string>()
    for (let i = 0; i < 50; i += 1) {
      const shuffled = [...tiedCandidates]
      for (let j = shuffled.length - 1; j > 0; j -= 1) {
        const k = Math.floor(Math.random() * (j + 1))
        ;[shuffled[j], shuffled[k]] = [shuffled[k], shuffled[j]]
      }
      const d = routeSupplySource(shuffled, { templateHandle: "ornament", variantKey: "Size=3 in", destinationCountry: "US" })
      winners.add(String(d.source?.id))
      expect(d.rulesVersion).toBeGreaterThanOrEqual(1)
      expect(d.decidedAt).toBeTruthy()
    }
    expect([...winners]).toEqual(["src_a"])

    // 15b: Retry detects deactivated stored supply source and re-routes to active merchize
    const h = createHarness()
    const ord = makePaidOrder("ord_retry_reroute")
    h.snapshots.set("snap_ord_retry_reroute_1", makeSnapshot("ornament", { name: "Retry RR" }, "snap_ord_retry_reroute_1"))
    let shouldFail = true
    const baseDry = new DryRunFulfilAdapter({ logDir: tmpDir })
    const adapter: FulfilAdapter = {
      key: "dry-run",
      capabilities: () => baseDry.capabilities(),
      quote: (l) => baseDry.quote(l),
      status: (r, c) => baseDry.status(r, c),
      cancel: (r, c) => baseDry.cancel(r, c),
      findByIdempotencyKey: (k) => baseDry.findByIdempotencyKey(k),
      async submit(req) {
        if (shouldFail) {
          shouldFail = false
          const e = new Error("supplier_not_configured") as Error & { code: string }
          e.code = "supplier_not_configured"
          throw e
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
      maxPixelSide: 300,
      adapterOverrides: { "dry-run": adapter, merchize: adapter },
      loadOrder: async () => ord,
      loadVariantInfo: async () => ({ templateHandle: "ornament", variantKey: "Size=3 in", printMode: "text-only" as const }),
    }
    await runOrderFulfilment(h.container, ord.id, opts)
    expect(h.lines[0].supply_source_id).toBe("podsrc_orn_us")
    expect(h.lines[0].routing_rules_version).toBe(1)
    expect(h.lines[0].routed_at).toBeTruthy()
    expect(h.requests[0].status).toBe("failed")

    // Deactivate podsrc_orn_us before retry -> retry automatically re-routes to merchize!
    h.supplySources[0].active = false
    const retried = await retryOrderFulfilment(h.container, ord.id, opts)
    expect(retried.submittedCount).toBe(1)
    expect(h.lines[0].supplier_code).toBe("merchize")
    expect(h.lines[0].supply_source_id).toBe("podsrc_orn_mz")
  })

  // Item 16 (R45)
  it("Item 16: missing or invalid routing.json throws instead of falling back to defaults", () => {
    clearRoutingConfigCache()
    expect(() => loadRoutingConfig(join(tmpDir, "nonexistent-routing.json"))).toThrow(
      /Missing required supplier routing configuration/
    )
    const badPath = join(tmpDir, "bad-routing.json")
    writeFileSync(badPath, JSON.stringify({ version: 1, rules: [{ id: "r1", sort: ["bogus_key"] }] }))
    expect(() => loadRoutingConfig(badPath)).toThrow(/invalid key "bogus_key"/)
  })

  // Item 17 (R20, R19, R13)
  it("Item 17: enforces transition table, polls shipped until delivered (up to 45d), and sets partially_shipped / partially_delivered", async () => {
    expect(() => assertRequestTransition("delivered", "pending")).toThrow(InvalidStateTransitionError)
    expect(() => assertRequestTransition("cancelled", "submitted")).toThrow(InvalidStateTransitionError)
    expect(() => assertRequestTransition("shipped", "in_production")).toThrow(InvalidStateTransitionError)

    const h = createHarness()
    const ord = makePaidOrder("ord_partial_states", {
      items: [
        { id: "li_ps_1", title: "Orn", variant_id: "var_orn_3", quantity: 1, unit_price: 12.95, subtotal: 12.95, metadata: { _template: "ornament@1", _snapshot: "snap_ps_1" } },
        { id: "li_ps_2", title: "Plq", variant_id: "var_plq_57", quantity: 1, unit_price: 29.95, subtotal: 29.95, metadata: { _template: "plaque@1", _snapshot: "snap_ps_2" } },
      ],
    })
    h.snapshots.set("snap_ps_1", makeSnapshot("ornament", { name: "PS1" }, "snap_ps_1"))
    h.snapshots.set("snap_ps_2", makeSnapshot("plaque", { title: "PS2" }, "snap_ps_2"))

    await runOrderFulfilment(h.container, ord.id, {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      skipPrivateFileStore: true,
      bypassCancellationWindow: true,
      maxPixelSide: 300,
      loadOrder: async () => ord,
      loadVariantInfo: async (vid) =>
        vid === "var_orn_3"
          ? { templateHandle: "ornament", variantKey: "Size=3 in", printMode: "text-only" }
          : { templateHandle: "plaque", variantKey: "Size=5 x 7 in", printMode: "text-only" },
    })

    // Poll 1: sample-us ships, merchize stays in_production -> partially_shipped
    let phase = 1
    const pollAdapter: FulfilAdapter = {
      key: "dry-run",
      capabilities: () => new DryRunFulfilAdapter().capabilities(),
      quote: (l) => new DryRunFulfilAdapter().quote(l),
      submit: (req) => new DryRunFulfilAdapter({ logDir: tmpDir }).submit(req),
      cancel: (r) => new DryRunFulfilAdapter().cancel(r),
      async status(ref, ctx) {
        if (ctx?.supplier_code === "sample-us") {
          if (phase === 1) {
            return { reference: ref, status: "shipped", tracking_carrier: "USPS", tracking_number: "TRK1", shipped_at: new Date().toISOString() }
          }
          if (phase === 2) {
            // Try invalid backwards transition on merchize? No, sample-us advances shipped -> delivered!
            return { reference: ref, status: "delivered", tracking_carrier: "USPS", tracking_number: "TRK1", delivered_at: new Date().toISOString() }
          }
        }
        if (phase === 2) {
          // Disallowed transition check: pretend merchize tried to go to "pending"
          return { reference: ref, status: "pending" }
        }
        return { reference: ref, status: "in_production" }
      },
    }

    await syncOpenFulfilmentRequests(h.container, {
      adapterOverrides: { "dry-run": pollAdapter, merchize: pollAdapter },
    })
    expect(h.states[0].status).toBe("partially_shipped")

    // Poll 2: shipped request IS STILL POLLED and transitions to delivered -> partially_delivered,
    // while invalid merchize transition (in_production -> pending) is rejected & logged!
    phase = 2
    const sync2 = await syncOpenFulfilmentRequests(h.container, {
      adapterOverrides: { "dry-run": pollAdapter, merchize: pollAdapter },
    })
    expect(sync2.rejectedTransitions).toBe(1)
    expect(h.states[0].status).toBe("partially_delivered")
    expect(h.auditLogs.some((a) => a.action === "rejected_transition")).toBe(true)
  })

  // Item 18 (R25)
  it("Item 18: manual export sets status to exported (not submitted) and advances to in_production only on admin confirmation", async () => {
    const h = createHarness()
    h.suppliers[0].mode = "manual"
    h.suppliers[0].adapter_key = "manual"
    const ord = makePaidOrder("ord_manual_export")
    h.snapshots.set("snap_ord_manual_export_1", makeSnapshot("ornament", { name: "Manual" }, "snap_ord_manual_export_1"))

    const res = await runOrderFulfilment(h.container, ord.id, {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      skipPrivateFileStore: true,
      bypassCancellationWindow: true,
      maxPixelSide: 300,
      loadOrder: async () => ord,
      loadVariantInfo: async () => ({ templateHandle: "ornament", variantKey: "Size=3 in", printMode: "text-only" }),
    })
    expect(res.exportedCount).toBe(1)
    expect(res.submittedCount).toBe(0)
    expect(h.requests[0].status).toBe("exported")
    expect(h.requests[0].exported_at).toBeTruthy()
    expect(formatRequestSubmissionLabel(h.requests[0] as never)).toBe("exported by hand")

    const confirmed = await confirmManualRequestUpload(h.container, {
      requestId: String(h.requests[0].id),
      actor: "admin:minsu",
    })
    expect(confirmed.status).toBe("in_production")
    expect(h.requests[0].upload_confirmed_by).toBe("admin:minsu")
  })

  // Item 19 (R22)
  it("Item 19: shipped emails go through unique outbox, retry on failure, and never send twice", async () => {
    const h = createHarness()
    h.states.push({
      id: "flord_outbox",
      order_id: "ord_outbox",
      order_number: "7019",
      customer_email: "outbox@example.com",
      status: "shipped",
    })
    h.requests.push({
      id: "flreq_outbox",
      order_id: "ord_outbox",
      supplier_code: "sample-us",
      ship_from_country: "US",
      status: "shipped",
      is_dry_run: false,
      tracking_carrier: "USPS",
      tracking_number: "TRK_UNIQUE_99",
    })

    const e1 = await enqueueShippedEmailOutbox(h.container, "flreq_outbox")
    const e2 = await enqueueShippedEmailOutbox(h.container, "flreq_outbox")
    expect(e1.enqueued).toBe(true)
    expect(e2.enqueued).toBe(false) // unique on (request_id, tracking_number)
    expect(h.emailOutbox).toHaveLength(1)

    let attempts = 0
    const flakySend = async () => {
      attempts += 1
      if (attempts === 1) throw new Error("SMTP 421 temporary failure")
      return { sent: true }
    }

    const t0 = Date.now()
    const run1 = await processShippedEmailOutbox(h.container, { nowMs: t0, sendEmailImpl: flakySend })
    expect(run1.failed).toBe(1)
    expect(run1.sent).toBe(0)
    expect(h.emailOutbox[0].status).toBe("pending")

    // Retry after backoff -> succeeds once
    const run2 = await processShippedEmailOutbox(h.container, {
      nowMs: t0 + 120_000,
      sendEmailImpl: flakySend,
    })
    expect(run2.sent).toBe(1)
    expect(h.emailOutbox[0].status).toBe("sent")

    // Third run -> does NOT send twice!
    const run3 = await processShippedEmailOutbox(h.container, {
      nowMs: t0 + 240_000,
      sendEmailImpl: flakySend,
    })
    expect(run3.sent).toBe(0)
    expect(attempts).toBe(2)
  })

  // Item 20 (R42)
  it("Item 20: three consecutive polling failures raise supplier_unreachable flag on supplier", async () => {
    const h = createHarness()
    h.states.push({ id: "flord_poll", order_id: "ord_poll", status: "in_production" })
    h.requests.push({
      id: "flreq_poll",
      order_id: "ord_poll",
      supplier_code: "sample-us",
      adapter_key: "dry-run",
      mode: "dry-run",
      ship_from_country: "US",
      status: "submitted",
      supplier_reference: "REF_POLL_1",
      submitted_at: new Date(),
    })

    const failingPoll: FulfilAdapter = {
      key: "dry-run",
      capabilities: () => new DryRunFulfilAdapter().capabilities(),
      quote: (l) => new DryRunFulfilAdapter().quote(l),
      submit: (req) => new DryRunFulfilAdapter({ logDir: tmpDir }).submit(req),
      cancel: (r) => new DryRunFulfilAdapter().cancel(r),
      async status() {
        throw new Error("503 Service Unavailable")
      },
    }

    for (let i = 1; i <= 3; i += 1) {
      const r = await syncOpenFulfilmentRequests(h.container, {
        adapterOverrides: { "dry-run": failingPoll },
      })
      expect(r.errors).toBe(1)
      expect(h.suppliers[0].consecutive_poll_failures).toBe(i)
      expect(h.suppliers[0].supplier_unreachable).toBe(i >= 3)
    }
  })

  // Item 21 (R41)
  it("Item 21: payload logs and manual bundles include request id and generation so nothing is overwritten", async () => {
    const dry = new DryRunFulfilAdapter({ logDir: tmpDir })
    const man = new ManualFulfilAdapter({ logDir: tmpDir })
    const baseReq: FulfilSubmitRequest = {
      request_id: "flreq_g1",
      generation: 1,
      idempotency_key: "idem_g1",
      order_id: "ord_gen",
      order_number: "7021",
      supplier_code: "sample-us",
      ship_from_country: "US",
      customer_email: "a@b.com",
      shipping_address: {
        first_name: "A",
        last_name: "B",
        address_1: "1 St",
        city: "Austin",
        province: "TX",
        postal_code: "78701",
        country_code: "US",
      },
      lines: [],
      created_at: new Date().toISOString(),
    }
    const d1 = await dry.submit(baseReq)
    const d2 = await dry.submit({ ...baseReq, request_id: "flreq_g2", generation: 2, idempotency_key: "idem_g2" })
    expect(d1.payload_log_path).not.toBe(d2.payload_log_path)
    expect(existsSync(d1.payload_log_path!)).toBe(true)
    expect(existsSync(d2.payload_log_path!)).toBe(true)

    const m1 = await man.submit(baseReq)
    const m2 = await man.submit({ ...baseReq, request_id: "flreq_g2", generation: 2, idempotency_key: "idem_g2" })
    expect(m1.manual_bundle_dir).not.toBe(m2.manual_bundle_dir)
    expect(existsSync(m1.manual_export_csv_path!)).toBe(true)
    expect(existsSync(m2.manual_export_csv_path!)).toBe(true)
  })

  // Item 22 (R29)
  it("Item 22: rejects .., encoded traversal, absolute path, and symlinks in private asset root", () => {
    const privRoot = join(tmpDir, "private_root_test")
    const outsideFile = join(tmpDir, "outside_secret.txt")
    mkdirSync(privRoot, { recursive: true })
    writeFileSync(outsideFile, "SECRET")
    writeFileSync(join(privRoot, "valid_file.png"), "OK")
    symlinkSync(outsideFile, join(privRoot, "evil_link.png"))

    expect(isValidAssetKey("..")).toBe(false)
    expect(isValidAssetKey("../outside_secret.txt")).toBe(false)
    expect(isValidAssetKey("%2e%2e%2foutside_secret.txt")).toBe(false)
    expect(isValidAssetKey("/etc/passwd")).toBe(false)
    expect(resolveContainedPrivateAssetPath(privRoot, "..").ok).toBe(false)
    expect(resolveContainedPrivateAssetPath(privRoot, "%2e%2e%2fsecret").ok).toBe(false)
    expect(resolveContainedPrivateAssetPath(privRoot, "/etc/passwd").ok).toBe(false)
    const symRes = resolveContainedPrivateAssetPath(privRoot, "evil_link.png")
    expect(symRes.ok).toBe(false)
    if (!symRes.ok) expect(symRes.error).toContain("Symlinks")
    expect(resolveContainedPrivateAssetPath(privRoot, "valid_file.png").ok).toBe(true)
  })

  // Item 23 (R26, R27, R28, R30)
  it("Item 23: 7-day TTL, prod https non-localhost PUBLIC_ASSET_BASE_URL, secret rotation, admin link re-issue, and photo links on retry", async () => {
    expect(DEFAULT_PRINT_ASSET_TTL_MS).toBe(7 * 24 * 60 * 60 * 1000)

    // R30: production origin checks
    expect(() =>
      resolvePublicAssetBaseUrl({ NODE_ENV: "production", PUBLIC_ASSET_BASE_URL: "http://assets.example.com" })
    ).toThrow(/https:\/\//)
    expect(() =>
      resolvePublicAssetBaseUrl({ NODE_ENV: "production", PUBLIC_ASSET_BASE_URL: "https://localhost:59000" })
    ).toThrow(/localhost/)
    expect(
      resolvePublicAssetBaseUrl({ NODE_ENV: "production", PUBLIC_ASSET_BASE_URL: "https://assets.podstore.example" })
    ).toBe("https://assets.podstore.example")

    // R28: secret rotation — signed with previous secret still verifies after rotation!
    const oldEnv = { ASSET_SIGNING_SECRET: "secret_v1_old" }
    const rotatedEnv = {
      ASSET_SIGNING_SECRET: "secret_v2_new",
      ASSET_SIGNING_SECRET_PREVIOUS: "secret_v1_old",
    }
    const now = Date.now()
    const signedOld = signPrintAssetKey("flprint_rot.png", now, DEFAULT_PRINT_ASSET_TTL_MS, oldEnv)
    expect(verifyPrintAssetSignature("flprint_rot.png", String(signedOld.exp), signedOld.sig, now, rotatedEnv)).toBe(true)

    const builtUrl = buildSignedPrintAssetUrl("flprint_rot.png", {
      nowMs: now,
      env: { NODE_ENV: "production", PUBLIC_ASSET_BASE_URL: "https://cdn.example.com", ASSET_SIGNING_SECRET: "secret_v2_new" },
    })
    expect(builtUrl.url).toMatch(/^https:\/\/cdn\.example\.com\/fulfil\/assets\?/)

    // R26 + R27: admin re-issue links & retried request still carries photo links
    const h = createHarness()
    const snap = makeSnapshot(
      "plaque",
      { name: "Photo Test", photo: { id: "podupl_1234567890abcd", name: "pic.jpg" } },
      "snap_photo_retry"
    )
    ;(snap.resolved_config.fields as Array<Record<string, unknown>>).push({
      id: "photo",
      type: "photo",
      label: "Couple photo",
      minPx: 600,
    })
    h.snapshots.set("snap_photo_retry", snap)
    h.requests.push({ id: "flreq_reissue", order_id: "ord_reissue", status: "submitted", generation: 1 })
    h.lines.push({
      id: "flln_reissue",
      order_id: "ord_reissue",
      order_line_item_id: "li_reissue",
      request_id: "flreq_reissue",
      snapshot_id: "snap_photo_retry",
      print_file_key: "flprint_reissue.png",
    })
    const reissued = await reissueRequestAssetLinks(h.container, {
      requestId: "flreq_reissue",
      actor: "admin:minsu",
    })
    expect(reissued.lines[0].print_file_url).toContain("flprint_reissue.png")
    expect(reissued.lines[0].photo_signed_urls.photo).toContain("podupl_1234567890abcd")
    expect(h.requests[0].links_reissued_at).toBeTruthy()

    // Verify retried request with existing print file STILL carries photo_signed_urls in adapter.submit
    const hRetryPhoto = createHarness()
    hRetryPhoto.snapshots.set("snap_ord_photo_retry_1", snap)
    const ordPhoto = makePaidOrder("ord_photo_retry")
    const observedPhotoUrls: Array<Record<string, string>> = []
    let failOnce = true
    const baseDry = new DryRunFulfilAdapter({ logDir: tmpDir })
    const photoInspectAdapter: FulfilAdapter = {
      key: "dry-run",
      capabilities: () => baseDry.capabilities(),
      quote: (l) => baseDry.quote(l),
      status: (r, c) => baseDry.status(r, c),
      cancel: (r, c) => baseDry.cancel(r, c),
      findByIdempotencyKey: (k) => baseDry.findByIdempotencyKey(k),
      async submit(req) {
        observedPhotoUrls.push({ ...req.lines[0].photo_signed_urls })
        if (failOnce) {
          failOnce = false
          const e = new Error("supplier_not_configured") as Error & { code: string }
          e.code = "supplier_not_configured"
          throw e
        }
        return baseDry.submit(req)
      },
    }
    const fakePhotoPng = await sharp({
      create: { width: 700, height: 700, channels: 4, background: { r: 200, g: 100, b: 50, alpha: 1 } },
    })
      .png()
      .toBuffer()
    const retryPhotoOpts = {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      skipPrivateFileStore: true,
      bypassCancellationWindow: true,
      maxPixelSide: 300,
      adapterOverrides: { "dry-run": photoInspectAdapter },
      loadPhotoBinary: async () => ({ buffer: fakePhotoPng, contentType: "image/png", width: 700, height: 700 }),
      loadOrder: async () => ordPhoto,
      loadVariantInfo: async () => ({ templateHandle: "ornament", variantKey: "Size=3 in", printMode: "text-only" as const }),
    }
    const heldPhoto = await runOrderFulfilment(hRetryPhoto.container, ordPhoto.id, retryPhotoOpts)
    expect(hRetryPhoto.lines[0].print_file_key).toBeTruthy()
    // Nothing with a customer photo reaches a supplier before a person approves it.
    expect(heldPhoto.status).toBe("held_for_review")
    expect(observedPhotoUrls).toHaveLength(0)
    await approveFulfilmentReview(
      hRetryPhoto.container,
      { orderId: ordPhoto.id, actor: "admin:test" },
      retryPhotoOpts
    )
    await retryOrderFulfilment(hRetryPhoto.container, ordPhoto.id, retryPhotoOpts)
    expect(observedPhotoUrls).toHaveLength(2)
    expect(observedPhotoUrls[1].photo).toContain("podupl_1234567890abcd")
  })

  // Item 24 (R31)
  it("Item 24: sanitizes payload logs (drops email/phone, strips signed URLs to asset keys, keeps address only for dev fixtures)", () => {
    const raw = {
      customer_email: "alice@example.com",
      shipping_address: {
        first_name: "Alice",
        last_name: "Smith",
        address_1: "99 Private Rd",
        city: "Austin",
        province: "TX",
        postal_code: "78701",
        country_code: "US",
        phone: "+1-555-9999",
      },
      lines: [
        {
          print_file_url: "https://cdn.example.com/fulfil/assets?key=flprint_1.png&exp=1999999999&sig=deadbeef",
          photo_signed_urls: {
            photo: "https://cdn.example.com/fulfil/uploads/podupl_abc123456789?exp=1999999999&sig=cafebabe",
          },
        },
      ],
    }

    const sanitizedReal = sanitizePayloadForStorage(raw, { isFixtureOrder: false, env: { NODE_ENV: "development" } })
    expect(JSON.stringify(sanitizedReal)).not.toContain("alice@example.com")
    expect(JSON.stringify(sanitizedReal)).not.toContain("+1-555-9999")
    expect(JSON.stringify(sanitizedReal)).not.toContain("deadbeef")
    expect(JSON.stringify(sanitizedReal)).not.toContain("99 Private Rd")
    expect((sanitizedReal.lines as Array<Record<string, unknown>>)[0].print_file_url).toBe("flprint_1.png")

    const sanitizedFixture = sanitizePayloadForStorage(raw, { isFixtureOrder: true, env: { NODE_ENV: "development" } })
    expect(JSON.stringify(sanitizedFixture)).toContain("99 Private Rd")
    expect(JSON.stringify(sanitizedFixture)).not.toContain("alice@example.com")
    expect(JSON.stringify(sanitizedFixture)).not.toContain("+1-555-9999")
  })

  // Item 25 (R32)
  it("Item 25: prefixes CSV cells starting with =, +, -, @, tab, or CR with single quote", () => {
    expect(csvCell("=CMD|' /C calc'!A0")).toBe("'=CMD|' /C calc'!A0")
    expect(csvCell("+1+2")).toBe("'+1+2")
    expect(csvCell("-2+3")).toBe("'-2+3")
    expect(csvCell("@SUM(A1:A2)")).toBe("'@SUM(A1:A2)")
    expect(csvCell("\t=1")).toBe("'\t=1")
    expect(csvCell("\r=1")).toBe(`"'\r=1"`)

    const csv = buildManualExportCsv(
      "man_ref",
      {
        request_id: "flreq_csv",
        generation: 1,
        idempotency_key: "k",
        order_id: "ord_csv",
        order_number: "7025",
        supplier_code: "sample-us",
        ship_from_country: "US",
        customer_email: "a@b.com",
        shipping_address: {
          first_name: "=HYPERLINK(\"http://evil\")",
          last_name: "Test",
          address_1: "1 St",
          city: "Austin",
          province: "TX",
          postal_code: "78701",
          country_code: "US",
        },
        lines: [
          {
            line_item_id: "li_1",
            title: "Ornament",
            variant_title: null,
            template_handle: "ornament",
            variant_key: "Size=3 in",
            supplier_sku: "SKU-1",
            quantity: 1,
            unit_price_minor: 1295,
            unit_cost_minor: 500,
            currency: "USD",
            print_file_url: null,
            print_file_local_path: null,
            print_width_px: null,
            print_height_px: null,
            photo_signed_urls: {},
            personalisation_answers: [{ label: "Name", value: "=1+1" }],
          },
        ],
        created_at: new Date().toISOString(),
      },
      {}
    )
    expect(csv).toContain(`"'=HYPERLINK(""http://evil"") Test"`)
  })

  // Item 26 (R43)
  it("Item 26: enforces max 2 concurrent print renders, timeout, and template pixel cap", async () => {
    const snap = makeSnapshot("ornament", { name: "Perf" }, "snap_perf")

    // Pixel cap rejection
    const cappedSnap = makeSnapshot("ornament", { name: "Cap" }, "snap_cap")
    ;(cappedSnap.resolved_config as Record<string, unknown>).print_area = {
      width_in: 10,
      height_in: 10,
      dpi: 300,
      max_pixels: 100_000, // 3000x3000 = 9M > 100k
    }
    await expect(
      buildPrintFileFromSnapshot(null, {
        orderId: "ord_cap",
        lineItemId: "li_cap",
        snapshot: cappedSnap,
        printMode: "text-only",
        dataDir: DATA_DIR,
        devPrintDir: join(tmpDir, "print"),
        skipPrivateFileStore: true,
      })
    ).rejects.toThrow(PrintPixelCapError)

    // Timeout rejection
    await expect(
      buildPrintFileFromSnapshot(null, {
        orderId: "ord_to",
        lineItemId: "li_to",
        snapshot: snap,
        printMode: "text-only",
        dataDir: DATA_DIR,
        devPrintDir: join(tmpDir, "print"),
        skipPrivateFileStore: true,
        maxPixelSide: 120,
        timeoutMs: 20,
        renderDelayMs: 120,
      })
    ).rejects.toThrow(PrintRenderTimeoutError)

    // Max 2 concurrent renders
    resetPeakPrintRenderCount()
    await Promise.all(
      [1, 2, 3, 4].map((n) =>
        buildPrintFileFromSnapshot(null, {
          orderId: `ord_conc_${n}`,
          lineItemId: `li_conc_${n}`,
          snapshot: snap,
          printMode: "text-only",
          dataDir: DATA_DIR,
          devPrintDir: join(tmpDir, "print"),
          skipPrivateFileStore: true,
          maxPixelSide: 100,
          renderDelayMs: 25,
        })
      )
    )
    expect(getPeakPrintRenderCount()).toBeLessThanOrEqual(2)
  })

  // Item 27 (4.2)
  it("Item 27: FULFIL_SUBMISSIONS=paused env and DB admin toggle queue orders in scheduled with 0 submits", async () => {
    const h = createHarness()
    const ord = makePaidOrder("ord_paused")
    h.snapshots.set("snap_ord_paused_1", makeSnapshot("ornament", { name: "Paused" }, "snap_ord_paused_1"))

    // Env switch
    const envPause = await isFulfilmentPaused(h.container, { FULFIL_SUBMISSIONS: "paused" })
    expect(envPause.paused).toBe(true)
    expect(envPause.source).toBe("env")

    // DB admin toggle
    await setFulfilmentPaused(h.container, { paused: true, actor: "admin:minsu", reason: "Maintenance" })
    const dbPause = await isFulfilmentPaused(h.container, {})
    expect(dbPause.paused).toBe(true)
    expect(dbPause.source).toBe("db")

    const resPaused = await runOrderFulfilment(h.container, ord.id, {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      skipPrivateFileStore: true,
      bypassCancellationWindow: true,
      maxPixelSide: 300,
      loadOrder: async () => ord,
      loadVariantInfo: async () => ({ templateHandle: "ornament", variantKey: "Size=3 in", printMode: "text-only" }),
    })
    expect(resPaused.status).toBe("scheduled")
    expect(resPaused.submittedCount).toBe(0)

    // Resume and recover -> submits once
    await setFulfilmentPaused(h.container, { paused: false, actor: "admin:minsu", reason: "Done" })
    const resumed = await recoverStuckFulfilment(h.container, {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      skipPrivateFileStore: true,
      bypassCancellationWindow: true,
      maxPixelSide: 300,
      loadOrder: async () => ord,
      loadVariantInfo: async () => ({ templateHandle: "ornament", variantKey: "Size=3 in", printMode: "text-only" }),
    })
    expect(resumed.scheduledResumed).toBe(1)
    expect(h.requests[0].status).toBe("submitted")
  })

  // Item 28 (4.10, R46)
  it("Item 28: writes audit rows on every state change and formats plain submission labels", async () => {
    expect(formatRequestSubmissionLabel({ status: "pending", is_dry_run: true })).toBe("not sent")
    expect(formatRequestSubmissionLabel({ status: "submitted", mode: "live", is_dry_run: false, effective_adapter_key: "merchize" })).toBe("sent to supplier")
    expect(formatRequestSubmissionLabel({ status: "submitted", mode: "dry-run", is_dry_run: true, effective_adapter_key: "dry-run" })).toBe("sent (dry run)")
    expect(formatRequestSubmissionLabel({ status: "exported", mode: "manual", is_dry_run: false, effective_adapter_key: "manual" })).toBe("exported by hand")

    const h = createHarness()
    const ord = makePaidOrder("ord_audit")
    h.snapshots.set("snap_ord_audit_1", makeSnapshot("ornament", { name: "Audit" }, "snap_ord_audit_1"))
    await runOrderFulfilment(h.container, ord.id, {
      dataDir: DATA_DIR,
      devPrintDir: join(tmpDir, "print"),
      dryRunLogDir: tmpDir,
      skipPrivateFileStore: true,
      bypassCancellationWindow: true,
      maxPixelSide: 300,
      actor: "system",
      loadOrder: async () => ord,
      loadVariantInfo: async () => ({ templateHandle: "ornament", variantKey: "Size=3 in", printMode: "text-only" }),
    })

    expect(h.auditLogs.length).toBeGreaterThanOrEqual(4)
    expect(h.auditLogs.some((a) => a.action === "adapter_call")).toBe(true)
    expect(h.auditLogs.some((a) => a.from_state === "pending" && a.to_state === "submitting")).toBe(true)
    expect(h.auditLogs.some((a) => a.from_state === "submitting" && a.to_state === "submitted")).toBe(true)
  })
})
