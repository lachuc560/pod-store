import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  assertProductionNoDemoRows,
  assertProductionStartupConfig,
  formatSafetySwitchLogLines,
  ProductionConfigError,
  resolveProductionSafetySwitches,
  validateProductionStartupConfig,
} from "../startup-config"
import { isDemoDataEnabled } from "../demo-data"

const tempDirs: string[] = []

function makeTempDataDir(overrides?: {
  suppliers?: Array<Record<string, unknown>>
  tax?: Record<string, unknown>
  sourceCsv?: string
  templateJson?: Record<string, unknown>
}): string {
  const dir = mkdtempSync(join(tmpdir(), "podstore-startup-cfg-"))
  tempDirs.push(dir)
  mkdirSync(join(dir, "suppliers", "sources"), { recursive: true })
  mkdirSync(join(dir, "templates"), { recursive: true })

  writeFileSync(
    join(dir, "suppliers", "suppliers.json"),
    JSON.stringify(
      overrides?.suppliers ?? [
        {
          code: "merchize",
          name: "Merchize",
          adapter_key: "merchize",
          mode: "live",
          active: true,
        },
      ]
    ),
    "utf8"
  )

  writeFileSync(
    join(dir, "tax.json"),
    JSON.stringify(
      overrides?.tax ?? {
        placeholder: false,
        regions: [
          {
            country_code: "us",
            default_rate: { name: "US Tax", code: "US", rate: 7.0, placeholder: false },
          },
        ],
      }
    ),
    "utf8"
  )

  writeFileSync(
    join(dir, "suppliers", "sources", "merchize.csv"),
    overrides?.sourceCsv ??
      "template,option_values,supplier_sku,cost,currency,production_min,production_max,ship_from,destinations,priority,active,placeholder\nornament,Size=3 in,MZ-ORN-3,4.50,USD,3,5,VN,US,1,true,false\n",
    "utf8"
  )

  writeFileSync(
    join(dir, "templates", "ornament.json"),
    JSON.stringify(
      overrides?.templateJson ?? {
        handle: "ornament",
        pricing: { currency: "USD", base_price: 12.95 },
      }
    ),
    "utf8"
  )

  return dir
}

function makeSafeProdEnv(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    NODE_ENV: "production",
    STORE_URL: "https://shop.example.com",
    DATABASE_URL: "postgres://podstore:r4nd0m_pr0d_db_p4ssw0rd_987654@postgres:5432/podstore",
    JWT_SECRET: "prod_jwt_k9x2m7q4v8b1n5c3z6w0r2t8y4u6i9o1",
    COOKIE_SECRET: "prod_cookie_a1s2d3f4g5h6j7k8l9q0w1e2r3t4",
    REVIEW_TOKEN_SECRET: "prod_review_z9x8c7v6b5n4m3l2k1j0h9g8f7d6",
    REVALIDATE_SECRET: "prod_reval_q1w2e3r4t5y6u7i8o9p0a1s2d3f4",
    ASSET_SIGNING_SECRET: "prod_asset_m1n2b3v4c5x6z7a8s9d0f1g2h3j4",
    BFF_AUTH_SECRET: "prod_bff_p9o8i7u6y5t4r3e2w1q0z9x8c7v6b5n4",
    MEILI_MASTER_KEY: "prod_meili_master_9f8e7d6c5b4a3210fedcba98",
    MEILI_INDEX_KEY: "prod_meili_index_1a2b3c4d5e6f708192a3b4c5",
    MEILI_SEARCH_KEY: "prod_meili_search_0f1e2d3c4b5a69788796a5b4",
    STRIPE_API_KEY: "stripe_placeholder_live_key_for_unit_test_only",
    STRIPE_PUBLISHABLE_KEY: "pk_fixture_for_unit_test_only",
    STRIPE_WEBHOOK_SECRET: "stripe_webhook_fixture_for_unit_test_only",
    SMTP_HOST: "smtp.example.com",
    SMTP_FROM: "orders@example.com",
    ...overrides,
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe("Production startup configuration guard (T08 item 3)", () => {
  it("skips strict production checks when NODE_ENV is development", () => {
    const dir = makeTempDataDir({
      suppliers: [{ code: "sample-us", adapter_key: "dry-run", mode: "dry-run", active: true }],
      tax: { placeholder: true, regions: [] },
    })
    const res = validateProductionStartupConfig(
      { NODE_ENV: "development", JWT_SECRET: "podstore_dev_jwt_secret_change_in_prod" },
      { dataDir: dir }
    )
    expect(res).toEqual({ ok: true, skipped: true })
  })

  it("passes in production when all secrets, payments, suppliers, tax, and costs are production-ready", () => {
    const dir = makeTempDataDir()
    const res = validateProductionStartupConfig(makeSafeProdEnv(), { dataDir: dir })
    expect(res).toEqual({ ok: true, skipped: false })
  })

  it("refuses to boot in production with default or short secrets", () => {
    const dir = makeTempDataDir()
    const env = makeSafeProdEnv({
      JWT_SECRET: "podstore_dev_jwt_secret_change_in_prod",
      COOKIE_SECRET: "short",
      DATABASE_URL: "postgres://podstore:podstore_dev@postgres:5432/podstore",
    })
    expect(() => assertProductionStartupConfig(env, { dataDir: dir })).toThrow(
      ProductionConfigError
    )
    const res = validateProductionStartupConfig(env, { dataDir: dir })
    expect(res.ok).toBe(false)
    if (!res.ok) {
      const codes = res.issues.map((i) => i.code)
      expect(codes).toContain("default_secret")
      expect(res.issues.some((i) => i.message.includes("JWT_SECRET"))).toBe(true)
      expect(res.issues.some((i) => i.message.includes("COOKIE_SECRET"))).toBe(true)
      expect(res.issues.some((i) => i.message.includes("DATABASE_URL"))).toBe(true)
    }
  })

  it("refuses to boot in production when MEILI_SEARCH_KEY equals MEILI_MASTER_KEY or MEILI_INDEX_KEY", () => {
    const dir = makeTempDataDir()
    const masterKey = "prod_meili_master_9f8e7d6c5b4a3210fedcba98"
    const res = validateProductionStartupConfig(
      makeSafeProdEnv({
        MEILI_MASTER_KEY: masterKey,
        MEILI_SEARCH_KEY: masterKey,
      }),
      { dataDir: dir }
    )
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.issues.some((i) => i.code === "meili_key_separation")).toBe(true)
    }
  })

  it("refuses to boot in production with the manual-test payment provider enabled", () => {
    const dir = makeTempDataDir()
    const res = validateProductionStartupConfig(
      makeSafeProdEnv({ ENABLE_MANUAL_TEST_PAYMENT: "1" }),
      { dataDir: dir }
    )
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.issues.some((i) => i.code === "manual_test_payment")).toBe(true)
    }
  })

  it("refuses to boot in production without a mail server unless ALLOW_FILE_MAIL=1", () => {
    const dir = makeTempDataDir()
    const refused = validateProductionStartupConfig(makeSafeProdEnv({ SMTP_HOST: "" }), { dataDir: dir })
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.issues.map((i) => i.code)).toEqual(["missing_smtp"])
    expect(
      validateProductionStartupConfig(makeSafeProdEnv({ SMTP_HOST: "", ALLOW_FILE_MAIL: "1" }), { dataDir: dir }).ok
    ).toBe(true)
  })

  it("refuses to boot in production with no live payment provider unless ALLOW_NO_LIVE_PAYMENTS=1", () => {
    const dir = makeTempDataDir()
    const noPayEnv = makeSafeProdEnv({ STRIPE_API_KEY: "" })
    const refused = validateProductionStartupConfig(noPayEnv, { dataDir: dir })
    expect(refused.ok).toBe(false)
    if (!refused.ok) {
      expect(refused.issues.some((i) => i.code === "missing_live_payment")).toBe(true)
    }

    const allowed = validateProductionStartupConfig(
      { ...noPayEnv, ALLOW_NO_LIVE_PAYMENTS: "1" },
      { dataDir: dir }
    )
    expect(allowed).toEqual({ ok: true, skipped: false })
  })

  it("refuses to boot in production with dry-run fulfillment adapter unless ALLOW_DRY_FULFIL=1", () => {
    const dir = makeTempDataDir({
      suppliers: [
        { code: "sample-us", name: "Sample", adapter_key: "dry-run", mode: "dry-run", active: true },
      ],
    })
    const refused = validateProductionStartupConfig(makeSafeProdEnv(), { dataDir: dir })
    expect(refused.ok).toBe(false)
    if (!refused.ok) {
      expect(refused.issues.some((i) => i.code === "dry_run_fulfilment")).toBe(true)
    }

    const allowed = validateProductionStartupConfig(
      makeSafeProdEnv({ ALLOW_DRY_FULFIL: "1" }),
      { dataDir: dir }
    )
    expect(allowed).toEqual({ ok: true, skipped: false })
  })

  it("refuses to boot in production with placeholder tax unless ALLOW_PLACEHOLDER_TAX=1", () => {
    const dir = makeTempDataDir({
      tax: {
        placeholder: true,
        regions: [
          { country_code: "us", default_rate: { name: "Est", code: "US-EST", rate: 6.5, placeholder: true } },
        ],
      },
    })
    const refused = validateProductionStartupConfig(makeSafeProdEnv(), { dataDir: dir })
    expect(refused.ok).toBe(false)
    if (!refused.ok) {
      expect(refused.issues.some((i) => i.code === "placeholder_tax")).toBe(true)
    }

    const allowed = validateProductionStartupConfig(
      makeSafeProdEnv({ ALLOW_PLACEHOLDER_TAX: "1" }),
      { dataDir: dir }
    )
    expect(allowed).toEqual({ ok: true, skipped: false })
  })

  it("refuses to boot in production with placeholder supplier or template costs unless ALLOW_PLACEHOLDER_COSTS=1", () => {
    const dir = makeTempDataDir({
      sourceCsv:
        "template,option_values,supplier_sku,cost,currency,production_min,production_max,ship_from,destinations,priority,active,placeholder\nornament,Size=3 in,MZ-ORN-3,4.50,USD,3,5,VN,US,1,true,true\n",
    })
    const refused = validateProductionStartupConfig(makeSafeProdEnv(), { dataDir: dir })
    expect(refused.ok).toBe(false)
    if (!refused.ok) {
      expect(resHasCode(refused.issues, "placeholder_costs")).toBe(true)
    }

    const allowed = validateProductionStartupConfig(
      makeSafeProdEnv({ ALLOW_PLACEHOLDER_COSTS: "1" }),
      { dataDir: dir }
    )
    expect(allowed).toEqual({ ok: true, skipped: false })
  })

  it("Item 2 (F9): rejects the real infra/.env.prod.example naming every bad variable without leaking values", () => {
    const dir = makeTempDataDir()
    const envExamplePath = resolve(__dirname, "../../../../../infra/.env.prod.example")
    const raw = readFileSync(envExamplePath, "utf8")
    const parsed: Record<string, string> = { NODE_ENV: "production" }
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith("#")) continue
      const eq = trimmed.indexOf("=")
      if (eq === -1) continue
      const k = trimmed.slice(0, eq).trim()
      const v = trimmed.slice(eq + 1).trim()
      parsed[k] = v
    }
    parsed.DATABASE_URL = `postgres://${parsed.POSTGRES_USER}:${parsed.POSTGRES_PASSWORD}@postgres:5432/${parsed.POSTGRES_DB}`
    parsed.REDIS_URL = `redis://:${parsed.REDIS_PASSWORD}@redis:6379`

    const res = validateProductionStartupConfig(parsed, { dataDir: dir })
    expect(res.ok).toBe(false)
    if (!res.ok) {
      const fullText = res.issues.map((i) => i.message).join("\n")
      for (const badVar of [
        "JWT_SECRET",
        "COOKIE_SECRET",
        "REVIEW_TOKEN_SECRET",
        "REVALIDATE_SECRET",
        "ASSET_SIGNING_SECRET",
        "MEILI_MASTER_KEY",
        "MEILI_INDEX_KEY",
        "MEILI_SEARCH_KEY",
        "POSTGRES_PASSWORD",
        "REDIS_PASSWORD",
        "MEDUSA_ADMIN_PASSWORD",
        "NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY",
        "DATABASE_URL",
        "REDIS_URL",
      ]) {
        expect(fullText).toContain(badVar)
      }
      // Values must NEVER appear in the error messages
      for (const secretKey of [
        "JWT_SECRET",
        "COOKIE_SECRET",
        "POSTGRES_PASSWORD",
        "REDIS_PASSWORD",
        "MEILI_MASTER_KEY",
        "MEDUSA_ADMIN_PASSWORD",
      ]) {
        expect(fullText).not.toContain(parsed[secretKey])
      }
    }
  })

  it("Item 2 (F9): rejects secrets under 32 chars, duplicate secrets, placeholder separators, and dev DB/Redis passwords", () => {
    const dir = makeTempDataDir()
    const shared = "a9b8c7d6e5f4g3h2j1k0m9n8p7q6r5s4t3"
    const res = validateProductionStartupConfig(
      makeSafeProdEnv({
        JWT_SECRET: shared,
        COOKIE_SECRET: shared, // duplicate!
        REVIEW_TOKEN_SECRET: "short_31_chars_0123456789abcdef", // 31 chars (< 32)
        REVALIDATE_SECRET: "k9x2m7q4v8b1n5_Place-Holder_z6w0r2t8", // placeholder with separator
        ASSET_SIGNING_SECRET: "k9x2m7q4v8b1n5_ExAmPlE_z6w0r2t8y4u6", // example case-insensitive
        REDIS_URL: "redis://:podstore_dev@redis:6379",
      }),
      { dataDir: dir }
    )
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(resHasCode(res.issues, "duplicate_secret")).toBe(true)
      const fullText = res.issues.map((i) => i.message).join("\n")
      expect(fullText).toContain("JWT_SECRET")
      expect(fullText).toContain("COOKIE_SECRET")
      expect(fullText).toContain("REVIEW_TOKEN_SECRET")
      expect(fullText).toContain("REVALIDATE_SECRET")
      expect(fullText).toContain("ASSET_SIGNING_SECRET")
      expect(fullText).toContain("REDIS_URL")
      expect(fullText).not.toContain(shared)
    }
  })

  it("Item 3 (F23): safety switches fail closed on unset/unparsable values, missing data files fail closed, and startup logs print every switch", () => {
    const unparsableSwitches = resolveProductionSafetySwitches({
      NODE_ENV: "production",
      ALLOW_DRY_FULFIL: "yes",
      MERCHIZE_ALLOW_UNVERIFIED: "maybe",
      ALLOW_PLACEHOLDER_TAX: "on",
      ALLOW_PLACEHOLDER_COSTS: "2",
      ALLOW_NO_LIVE_PAYMENTS: "enabled",
      ALLOW_FILE_MAIL: "yes",
      ALLOW_LOCAL_MANUAL_TEST_PAYMENT: "trueish",
      DEMO_CATALOG: "YES",
      FULFIL_SUBMISSIONS: "running",
    })
    expect(unparsableSwitches).toEqual({
      ALLOW_DRY_FULFIL: false,
      MERCHIZE_ALLOW_UNVERIFIED: false,
      ALLOW_PLACEHOLDER_TAX: false,
      ALLOW_PLACEHOLDER_COSTS: false,
      ALLOW_NO_LIVE_PAYMENTS: false,
      ALLOW_FILE_MAIL: false,
      ALLOW_LOCAL_MANUAL_TEST_PAYMENT: false,
      DEMO_CATALOG: false,
      DEMO_DATA: false,
      FULFIL_SUBMISSIONS: "paused",
    })

    const unsetSwitches = resolveProductionSafetySwitches({ NODE_ENV: "production" })
    expect(unsetSwitches.FULFIL_SUBMISSIONS).toBe("paused")
    expect(unsetSwitches.ALLOW_DRY_FULFIL).toBe(false)
    expect(unsetSwitches.DEMO_CATALOG).toBe(false)

    const logLines = formatSafetySwitchLogLines({ NODE_ENV: "production", ADMIN_ALLOW_IPS: "" })
    expect(logLines.some((l) => l.includes("ALLOW_DRY_FULFIL=false"))).toBe(true)
    expect(logLines.some((l) => l.includes("MERCHIZE_ALLOW_UNVERIFIED=false"))).toBe(true)
    expect(logLines.some((l) => l.includes("ALLOW_PLACEHOLDER_TAX=false"))).toBe(true)
    expect(logLines.some((l) => l.includes("ALLOW_PLACEHOLDER_COSTS=false"))).toBe(true)
    expect(logLines.some((l) => l.includes("DEMO_CATALOG=false"))).toBe(true)
    expect(logLines.some((l) => l.includes("FULFIL_SUBMISSIONS=paused"))).toBe(true)
    expect(logLines.some((l) => l.includes("ADMIN_ALLOW_IPS is empty"))).toBe(true)

    // Missing data directory files must fail closed (not silently pass!)
    const emptyDir = mkdtempSync(join(tmpdir(), "podstore-empty-data-"))
    tempDirs.push(emptyDir)
    const missingRes = validateProductionStartupConfig(makeSafeProdEnv(), { dataDir: emptyDir })
    expect(missingRes.ok).toBe(false)
    if (!missingRes.ok) {
      expect(resHasCode(missingRes.issues, "dry_run_fulfilment")).toBe(true)
      expect(resHasCode(missingRes.issues, "placeholder_tax")).toBe(true)
      expect(resHasCode(missingRes.issues, "placeholder_costs")).toBe(true)
    }
  })

  it("Item 12 (F22): ALLOW_LOCAL_MANUAL_TEST_PAYMENT=1 is refused on non-localhost DOMAIN and allowed only on localhost", () => {
    const dir = makeTempDataDir()
    const refusedRemote = validateProductionStartupConfig(
      makeSafeProdEnv({
        STRIPE_API_KEY: "",
        ALLOW_LOCAL_MANUAL_TEST_PAYMENT: "1",
        DOMAIN: "shop.example.com",
      }),
      { dataDir: dir }
    )
    expect(refusedRemote.ok).toBe(false)
    if (!refusedRemote.ok) {
      expect(resHasCode(refusedRemote.issues, "manual_test_payment")).toBe(true)
    }

    const allowedLocal = validateProductionStartupConfig(
      makeSafeProdEnv({
        STRIPE_API_KEY: "",
        ALLOW_LOCAL_MANUAL_TEST_PAYMENT: "1",
        DOMAIN: "localhost",
      }),
      { dataDir: dir }
    )
    expect(allowedLocal).toEqual({ ok: true, skipped: false })
  })

  it("T09b: refuses production boot with DEMO_DATA=1 or any remaining is_demo rows", async () => {
    const dir = makeTempDataDir()

    const demoEnvRefused = validateProductionStartupConfig(
      makeSafeProdEnv({ DEMO_DATA: "1" }),
      { dataDir: dir }
    )
    expect(demoEnvRefused.ok).toBe(false)
    if (!demoEnvRefused.ok) {
      expect(resHasCode(demoEnvRefused.issues, "demo_data_enabled")).toBe(true)
      expect(demoEnvRefused.issues.map((i) => i.message).join(" ")).toContain("demo:clear")
    }

    const demoRowsRefused = validateProductionStartupConfig(makeSafeProdEnv({ DEMO_DATA: "0" }), {
      dataDir: dir,
      demoRowCounts: { pod_review: 12, pod_storefront_event: 4 },
    })
    expect(demoRowsRefused.ok).toBe(false)
    if (!demoRowsRefused.ok) {
      expect(resHasCode(demoRowsRefused.issues, "demo_data_rows")).toBe(true)
      const msg = demoRowsRefused.issues.map((i) => i.message).join(" ")
      expect(msg).toContain("pod_review=12")
      expect(msg).toContain("pnpm demo:clear")
    }

    await expect(
      assertProductionNoDemoRows(makeSafeProdEnv({ DEMO_DATA: "0" }), async () => ({
        pod_review: 2,
      }))
    ).rejects.toThrow(/pnpm demo:clear/i)

    await expect(
      assertProductionNoDemoRows(makeSafeProdEnv({ DEMO_DATA: "0" }), async () => ({
        pod_review: 0,
        pod_review_photo: 0,
        pod_review_helpful_vote: 0,
        pod_storefront_event: 0,
        pod_product_order_counter: 0,
      }))
    ).resolves.toBeUndefined()

    expect(isDemoDataEnabled({ NODE_ENV: "production", DEMO_DATA: "1" })).toBe(false)
    expect(isDemoDataEnabled({ NODE_ENV: "development", DEMO_DATA: "0" })).toBe(false)
    expect(isDemoDataEnabled({ NODE_ENV: "development" })).toBe(false)
    expect(isDemoDataEnabled({ NODE_ENV: "development", DEMO_DATA: "1" })).toBe(true)
  })

  it("T09b: production env, compose, smoke script, and launch checklist enforce DEMO_DATA=0", () => {
    const repoRoot = resolve(__dirname, "../../../../..")
    const prodEnvExample = readFileSync(join(repoRoot, "infra/.env.prod.example"), "utf8")
    const prodCompose = readFileSync(join(repoRoot, "infra/docker-compose.prod.yml"), "utf8")
    const prodLocal = readFileSync(join(repoRoot, "scripts/prod-local.sh"), "utf8")
    const checklistGen = readFileSync(
      join(repoRoot, "scripts/generate-launch-checklist.mjs"),
      "utf8"
    )

    expect(prodEnvExample).toMatch(/^DEMO_DATA=0$/m)
    expect(prodCompose).toContain("DEMO_DATA: ${DEMO_DATA:-0}")
    expect(prodLocal).toMatch(/^DEMO_DATA=0$/m)
    expect(prodLocal).toContain("AggregateRating")
    expect(checklistGen).toContain("DEMO_DATA=0")
    expect(checklistGen).toContain("pnpm demo:clear")
  })
})

function resHasCode(issues: ReadonlyArray<{ code: string }>, code: string): boolean {
  return issues.some((i) => i.code === code)
}
