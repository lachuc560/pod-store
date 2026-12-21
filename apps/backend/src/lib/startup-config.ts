import { errorMessage } from "./error-message"
import { parse } from "csv-parse/sync"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join, resolve } from "node:path"
import { resolveRepoDataDir } from "./catalog-data"
import { DEMO_DATA_TABLES } from "./demo-data"
import {
  buildPaymentProvidersConfig,
  isPayPalConfigured,
  isStripeCheckoutReady,
  isStripeConfigured,
  isLocalhostDomain,
  isLocalManualTestAllowed,
  isProductionEnv,
  MANUAL_TEST_PROVIDER_ID,
} from "./payment-config"
import { isEnvFulfilSubmissionsPaused } from "../modules/fulfil/service"

export interface StartupConfigIssue {
  code:
    | "default_secret"
    | "duplicate_secret"
    | "meili_key_separation"
    | "invalid_store_url"
    | "manual_test_payment"
    | "missing_live_payment"
    | "incomplete_payment_config"
    | "missing_smtp"
    | "dry_run_fulfilment"
    | "placeholder_tax"
    | "placeholder_costs"
    | "demo_data_enabled"
    | "demo_data_rows"
  message: string
}

export class ProductionConfigError extends Error {
  readonly issues: readonly StartupConfigIssue[]

  constructor(issues: readonly StartupConfigIssue[]) {
    const summary = issues.map((i) => `- [${i.code}] ${i.message}`).join("\n")
    super(`Refusing to boot in production due to unsafe configuration:\n${summary}`)
    this.name = "ProductionConfigError"
    this.issues = issues
  }
}

export interface ValidateStartupConfigOptions {
  dataDir?: string
  logSwitches?: boolean
  demoRowCounts?: Partial<Record<string, number>>
}

export const MIN_SECRET_LENGTH = 32

const FORBIDDEN_SECRET_PATTERNS: readonly RegExp[] = [
  /replace/i,
  /change[-_.\s]?me/i,
  /change[-_.\s]?in[-_.\s]?prod/i,
  /example/i,
  /placeholder/i,
  /podstore[-_.\s]?dev/i,
  /dev[-_.\s]?(secret|key|pass)/i,
  /supersecret/i,
  /podstore_meili_dev_key/i,
]

const DEV_DB_REDIS_PASSWORDS = new Set([
  "podstore_dev",
  "podstore",
  "postgres",
  "redis",
  "password",
  "dev",
  "local",
  "test",
  "changeme",
])

function nonEmpty(value: string | undefined): string {
  return typeof value === "string" ? value.trim() : ""
}

/**
 * F23: Strict fail-closed boolean switch parser.
 * Only exact "1" or "true" (case-insensitive) enables a dangerous/override switch.
 * Unset, empty, "0", "false", or any unparsable string fails closed to `false` (the safe choice).
 */
export function parseFailClosedBoolSwitch(
  raw: string | undefined
): { enabled: boolean; valid: boolean } {
  const v = nonEmpty(raw).toLowerCase()
  if (!v) return { enabled: false, valid: true }
  if (v === "1") return { enabled: true, valid: true }
  if (v === "0" || v === "false") return { enabled: false, valid: true }
  return { enabled: false, valid: false }
}

export interface ProductionSafetySwitches {
  ALLOW_DRY_FULFIL: boolean
  MERCHIZE_ALLOW_UNVERIFIED: boolean
  ALLOW_PLACEHOLDER_TAX: boolean
  ALLOW_PLACEHOLDER_COSTS: boolean
  ALLOW_NO_LIVE_PAYMENTS: boolean
  ALLOW_FILE_MAIL: boolean
  ALLOW_LOCAL_MANUAL_TEST_PAYMENT: boolean
  DEMO_CATALOG: boolean
  DEMO_DATA: boolean
  FULFIL_SUBMISSIONS: "paused" | "active"
}

export function resolveProductionSafetySwitches(
  env: Record<string, string | undefined> = process.env
): ProductionSafetySwitches {
  const fulfilState = isEnvFulfilSubmissionsPaused(env)
  return {
    ALLOW_DRY_FULFIL: parseFailClosedBoolSwitch(env.ALLOW_DRY_FULFIL).enabled,
    MERCHIZE_ALLOW_UNVERIFIED: parseFailClosedBoolSwitch(env.MERCHIZE_ALLOW_UNVERIFIED).enabled,
    ALLOW_PLACEHOLDER_TAX: parseFailClosedBoolSwitch(env.ALLOW_PLACEHOLDER_TAX).enabled,
    ALLOW_PLACEHOLDER_COSTS: parseFailClosedBoolSwitch(env.ALLOW_PLACEHOLDER_COSTS).enabled,
    ALLOW_NO_LIVE_PAYMENTS: parseFailClosedBoolSwitch(env.ALLOW_NO_LIVE_PAYMENTS).enabled,
    ALLOW_FILE_MAIL: parseFailClosedBoolSwitch(env.ALLOW_FILE_MAIL).enabled,
    ALLOW_LOCAL_MANUAL_TEST_PAYMENT: parseFailClosedBoolSwitch(env.ALLOW_LOCAL_MANUAL_TEST_PAYMENT)
      .enabled,
    DEMO_CATALOG: parseFailClosedBoolSwitch(env.DEMO_CATALOG).enabled,
    DEMO_DATA: parseFailClosedBoolSwitch(env.DEMO_DATA).enabled,
    FULFIL_SUBMISSIONS: fulfilState.effective,
  }
}

export function formatSafetySwitchLogLines(
  env: Record<string, string | undefined> = process.env
): string[] {
  const sw = resolveProductionSafetySwitches(env)
  const lines = [
    `[startup-switch] ALLOW_DRY_FULFIL=${sw.ALLOW_DRY_FULFIL} (${sw.ALLOW_DRY_FULFIL ? "override" : "safe"})`,
    `[startup-switch] MERCHIZE_ALLOW_UNVERIFIED=${sw.MERCHIZE_ALLOW_UNVERIFIED} (${sw.MERCHIZE_ALLOW_UNVERIFIED ? "override" : "safe"})`,
    `[startup-switch] ALLOW_PLACEHOLDER_TAX=${sw.ALLOW_PLACEHOLDER_TAX} (${sw.ALLOW_PLACEHOLDER_TAX ? "override" : "safe"})`,
    `[startup-switch] ALLOW_PLACEHOLDER_COSTS=${sw.ALLOW_PLACEHOLDER_COSTS} (${sw.ALLOW_PLACEHOLDER_COSTS ? "override" : "safe"})`,
    `[startup-switch] ALLOW_NO_LIVE_PAYMENTS=${sw.ALLOW_NO_LIVE_PAYMENTS} (${sw.ALLOW_NO_LIVE_PAYMENTS ? "override" : "safe"})`,
    `[startup-switch] ALLOW_FILE_MAIL=${sw.ALLOW_FILE_MAIL} (${sw.ALLOW_FILE_MAIL ? "override" : "safe"})`,
    `[startup-switch] ALLOW_LOCAL_MANUAL_TEST_PAYMENT=${sw.ALLOW_LOCAL_MANUAL_TEST_PAYMENT} (${sw.ALLOW_LOCAL_MANUAL_TEST_PAYMENT ? "override" : "safe"})`,
    `[startup-switch] DEMO_CATALOG=${sw.DEMO_CATALOG} (${sw.DEMO_CATALOG ? "override" : "safe"})`,
    `[startup-switch] DEMO_DATA=${sw.DEMO_DATA} (${sw.DEMO_DATA ? "forbidden" : "safe"})`,
    `[startup-switch] FULFIL_SUBMISSIONS=${sw.FULFIL_SUBMISSIONS} (${sw.FULFIL_SUBMISSIONS === "paused" ? "safe" : "live"})`,
  ]
  if (isProductionEnv(env) && !nonEmpty(env.ADMIN_ALLOW_IPS)) {
    lines.push(
      "[startup-warning] ADMIN_ALLOW_IPS is empty in production; admin host and /admin routes will answer 403 until an allow-list is configured."
    )
  }
  return lines
}

function hasForbiddenSecretPattern(value: string): boolean {
  const collapsed = value.replace(/[^a-z0-9]/gi, "")
  return FORBIDDEN_SECRET_PATTERNS.some((re) => re.test(value) || re.test(collapsed))
}

function isLowEntropySecret(value: string): boolean {
  const uniqueChars = new Set(value).size
  return uniqueChars < 6
}

export function isWeakOrDefaultSecret(value: string | undefined): boolean {
  const v = nonEmpty(value)
  if (v.length < MIN_SECRET_LENGTH) return true
  if (hasForbiddenSecretPattern(v)) return true
  if (isLowEntropySecret(v)) return true
  return false
}

function extractUrlPassword(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl)
    return parsed.password ? decodeURIComponent(parsed.password) : ""
  } catch {
    return null
  }
}

function isWeakDbOrRedisPassword(password: string): boolean {
  const trimmed = password.trim()
  if (!trimmed) return true
  if (DEV_DB_REDIS_PASSWORDS.has(trimmed.toLowerCase())) return true
  if (hasForbiddenSecretPattern(trimmed)) return true
  if (trimmed.length < 16) return true
  if (isLowEntropySecret(trimmed)) return true
  return false
}

function checkDefaultSecrets(env: Record<string, string | undefined>): StartupConfigIssue[] {
  const issues: StartupConfigIssue[] = []
  const requiredSecrets = [
    "JWT_SECRET",
    "COOKIE_SECRET",
    "REVIEW_TOKEN_SECRET",
    "REVALIDATE_SECRET",
    "ASSET_SIGNING_SECRET",
    "BFF_AUTH_SECRET",
    "MEILI_MASTER_KEY",
    "MEILI_INDEX_KEY",
    "MEILI_SEARCH_KEY",
  ] as const

  const optionalSecrets = ["ASSET_SIGNING_SECRET_PREVIOUS", "FULFIL_SIGNING_SECRET"] as const

  const secretValuesForUniqueness: Array<{ name: string; value: string }> = []

  for (const name of requiredSecrets) {
    const val = nonEmpty(env[name])
    if (!val) {
      issues.push({
        code: "default_secret",
        message: `${name} must be set to a strong random secret (at least ${MIN_SECRET_LENGTH} characters) in production.`,
      })
    } else {
      secretValuesForUniqueness.push({ name, value: val })
      if (isWeakOrDefaultSecret(val)) {
        issues.push({
          code: "default_secret",
          message: `${name} uses a default, placeholder, low-entropy, or short value (minimum ${MIN_SECRET_LENGTH} characters).`,
        })
      }
    }
  }

  for (const name of optionalSecrets) {
    const val = nonEmpty(env[name])
    if (!val) continue
    secretValuesForUniqueness.push({ name, value: val })
    if (isWeakOrDefaultSecret(val)) {
      issues.push({
        code: "default_secret",
        message: `${name} uses a default, placeholder, low-entropy, or short value (minimum ${MIN_SECRET_LENGTH} characters).`,
      })
    }
  }

  // Check POSTGRES_PASSWORD (when provided in env) and DATABASE_URL password
  const pgPass = nonEmpty(env.POSTGRES_PASSWORD)
  if (pgPass) {
    secretValuesForUniqueness.push({ name: "POSTGRES_PASSWORD", value: pgPass })
    if (isWeakOrDefaultSecret(pgPass) || isWeakDbOrRedisPassword(pgPass)) {
      issues.push({
        code: "default_secret",
        message: `POSTGRES_PASSWORD uses a development, placeholder, or short password (minimum ${MIN_SECRET_LENGTH} characters).`,
      })
    }
  }

  const dbUrl = nonEmpty(env.DATABASE_URL)
  if (!dbUrl) {
    issues.push({
      code: "default_secret",
      message: "DATABASE_URL is required in production.",
    })
  } else {
    const urlPass = extractUrlPassword(dbUrl)
    if (
      urlPass === null ||
      isWeakDbOrRedisPassword(urlPass) ||
      hasForbiddenSecretPattern(dbUrl)
    ) {
      issues.push({
        code: "default_secret",
        message: "DATABASE_URL contains a missing, development, placeholder, or short password.",
      })
    }
  }

  // Check REDIS_PASSWORD (when provided in env) and REDIS_URL password
  const redisPass = nonEmpty(env.REDIS_PASSWORD)
  if (redisPass) {
    secretValuesForUniqueness.push({ name: "REDIS_PASSWORD", value: redisPass })
    if (isWeakOrDefaultSecret(redisPass) || isWeakDbOrRedisPassword(redisPass)) {
      issues.push({
        code: "default_secret",
        message: `REDIS_PASSWORD uses a development, placeholder, or short password (minimum ${MIN_SECRET_LENGTH} characters).`,
      })
    }
  }

  const redisUrl = nonEmpty(env.REDIS_URL)
  if (redisUrl) {
    const urlPass = extractUrlPassword(redisUrl)
    if (
      urlPass === null ||
      (urlPass !== "" && isWeakDbOrRedisPassword(urlPass)) ||
      hasForbiddenSecretPattern(redisUrl)
    ) {
      issues.push({
        code: "default_secret",
        message: "REDIS_URL contains a development, placeholder, or short password.",
      })
    }
  }

  // Check bootstrap admin password & publishable key if present in env
  const adminPass = nonEmpty(env.MEDUSA_ADMIN_PASSWORD)
  if (adminPass) {
    secretValuesForUniqueness.push({ name: "MEDUSA_ADMIN_PASSWORD", value: adminPass })
    if (hasForbiddenSecretPattern(adminPass) || adminPass.length < 16 || isLowEntropySecret(adminPass)) {
      issues.push({
        code: "default_secret",
        message: "MEDUSA_ADMIN_PASSWORD uses a placeholder, low-entropy, or short value.",
      })
    }
  }

  const pubKey = nonEmpty(env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY)
  if (pubKey && hasForbiddenSecretPattern(pubKey)) {
    issues.push({
      code: "default_secret",
      message: "NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY uses a placeholder value.",
    })
  }

  // Check explicit Meilisearch key separation
  const masterKey = nonEmpty(env.MEILI_MASTER_KEY)
  const searchKey = nonEmpty(env.MEILI_SEARCH_KEY)
  const indexKey = nonEmpty(env.MEILI_INDEX_KEY)

  if (searchKey && masterKey && searchKey === masterKey) {
    issues.push({
      code: "meili_key_separation",
      message: "MEILI_SEARCH_KEY must be a dedicated search-only key, not MEILI_MASTER_KEY.",
    })
  }
  if (searchKey && indexKey && searchKey === indexKey) {
    issues.push({
      code: "meili_key_separation",
      message: "MEILI_SEARCH_KEY must be separate from MEILI_INDEX_KEY.",
    })
  }

  // F9: Reject ANY two distinct secrets that share the exact same value (report variable names ONLY)
  const seenByValue = new Map<string, string[]>()
  for (const entry of secretValuesForUniqueness) {
    const list = seenByValue.get(entry.value) || []
    list.push(entry.name)
    seenByValue.set(entry.value, list)
  }
  for (const names of seenByValue.values()) {
    if (names.length > 1) {
      issues.push({
        code: "duplicate_secret",
        message: `Secrets must be unique; duplicate values detected across: ${names.join(", ")}.`,
      })
    }
  }

  return issues
}

function checkPaymentProviders(env: Record<string, string | undefined>): StartupConfigIssue[] {
  const issues: StartupConfigIssue[] = []
  const switches = resolveProductionSafetySwitches(env)

  const explicitManualFlag = nonEmpty(env.ENABLE_MANUAL_TEST_PAYMENT).toLowerCase()
  const explicitList = nonEmpty(env.PAYMENT_PROVIDERS).toLowerCase()
  const allowLocalManual = switches.ALLOW_LOCAL_MANUAL_TEST_PAYMENT
  const localManualPermitted = isLocalManualTestAllowed(env)

  if (allowLocalManual && !isLocalhostDomain(env)) {
    issues.push({
      code: "manual_test_payment",
      message:
        "ALLOW_LOCAL_MANUAL_TEST_PAYMENT is refused on any non-localhost DOMAIN.",
    })
  }

  const builtProviders = buildPaymentProvidersConfig(env)
  const hasManualBuilt = builtProviders.some(
    (p) => p.resolve.includes("payment-manual-test") || p.id === MANUAL_TEST_PROVIDER_ID
  )

  if (
    explicitManualFlag === "1" ||
    explicitManualFlag === "true" ||
    explicitList.includes("manual-test") ||
    (hasManualBuilt && !localManualPermitted)
  ) {
    issues.push({
      code: "manual_test_payment",
      message: "The manual-test payment provider is forbidden in production.",
    })
  }

  // Half a configuration looks fine at boot and then loses orders, so refuse it.
  if (isStripeConfigured(env)) {
    const missing = [
      ...(isStripeCheckoutReady(env) ? [] : ["STRIPE_PUBLISHABLE_KEY (pk_...)"]),
      ...(nonEmpty(env.STRIPE_WEBHOOK_SECRET) ? [] : ["STRIPE_WEBHOOK_SECRET"]),
    ]
    if (missing.length > 0) {
      issues.push({
        code: "incomplete_payment_config",
        message: `STRIPE_API_KEY is set but ${missing.join(" and ")} is missing. Without the publishable key no card form is shown; without the webhook secret a shopper who closes the tab after paying gets no order.`,
      })
    } else {
      const secretIsTest = /^(sk|rk)_test_/.test(nonEmpty(env.STRIPE_API_KEY))
      const publishableIsTest = nonEmpty(env.STRIPE_PUBLISHABLE_KEY).startsWith("pk_test_")
      if (secretIsTest !== publishableIsTest) {
        issues.push({
          code: "incomplete_payment_config",
          message: "STRIPE_API_KEY and STRIPE_PUBLISHABLE_KEY must both be test keys or both be live keys.",
        })
      }
    }
  }
  if (isPayPalConfigured(env)) {
    const missing = [
      ...(nonEmpty(env.PAYPAL_WEBHOOK_ID) ? [] : ["PAYPAL_WEBHOOK_ID"]),
      ...(nonEmpty(env.STOREFRONT_URL) || nonEmpty(env.STORE_URL) ? [] : ["STOREFRONT_URL"]),
    ]
    if (missing.length > 0) {
      issues.push({
        code: "incomplete_payment_config",
        message: `PayPal is configured but ${missing.join(" and ")} is missing.`,
      })
    }
  }

  if (builtProviders.length === 0 && !switches.ALLOW_NO_LIVE_PAYMENTS) {
    issues.push({
      code: "missing_live_payment",
      message:
        "No live payment provider (Stripe or PayPal) is configured in production. Configure STRIPE_API_KEY or PAYPAL_CLIENT_ID/PAYPAL_CLIENT_SECRET (or set ALLOW_NO_LIVE_PAYMENTS=1 for local smoke testing).",
    })
  }

  return issues
}

/** Without SMTP every mail goes to a file and still counts as sent, so shoppers hear nothing. */
function checkMail(env: Record<string, string | undefined>): StartupConfigIssue[] {
  if (resolveProductionSafetySwitches(env).ALLOW_FILE_MAIL) return []
  const missing = ["SMTP_HOST", "SMTP_FROM"].filter((name) => !nonEmpty(env[name]))
  if (missing.length === 0) return []
  return [
    {
      code: "missing_smtp",
      message: `${missing.join(" and ")} is missing, so order emails would be written to a file instead of sent. Configure SMTP (or set ALLOW_FILE_MAIL=1 for local smoke testing).`,
    },
  ]
}

function checkDryRunFulfilment(
  env: Record<string, string | undefined>,
  dataDir: string
): StartupConfigIssue[] {
  const switches = resolveProductionSafetySwitches(env)
  if (switches.ALLOW_DRY_FULFIL) {
    return []
  }

  const suppliersPath = join(dataDir, "suppliers", "suppliers.json")
  if (!existsSync(suppliersPath)) {
    return [
      {
        code: "dry_run_fulfilment",
        message: `Required supplier configuration file is missing at ${suppliersPath} (fails closed).`,
      },
    ]
  }

  try {
    const raw = JSON.parse(readFileSync(suppliersPath, "utf8")) as unknown
    if (!Array.isArray(raw)) {
      return [
        {
          code: "dry_run_fulfilment",
          message: `Invalid supplier configuration at ${suppliersPath}: expected a JSON array (fails closed).`,
        },
      ]
    }
    const drySuppliers = (
      raw as Array<{
        code?: string
        active?: boolean
        mode?: string
        adapter_key?: string
      }>
    ).filter(
      (s) =>
        s.active !== false &&
        (s.mode === "dry-run" || s.adapter_key === "dry-run")
    )
    if (drySuppliers.length > 0) {
      const codes = drySuppliers.map((s) => s.code || s.adapter_key || "unknown").join(", ")
      return [
        {
          code: "dry_run_fulfilment",
          message: `Active dry-run fulfillment suppliers (${codes}) are refused in production unless ALLOW_DRY_FULFIL=1.`,
        },
      ]
    }
  } catch (err) {
    return [
      {
        code: "dry_run_fulfilment",
        message: `Unable to read ${suppliersPath} to verify fulfillment adapters: ${errorMessage(err)}`,
      },
    ]
  }

  return []
}

function checkPlaceholderTax(
  env: Record<string, string | undefined>,
  dataDir: string
): StartupConfigIssue[] {
  const switches = resolveProductionSafetySwitches(env)
  if (switches.ALLOW_PLACEHOLDER_TAX) {
    return []
  }

  const taxPath = join(dataDir, "tax.json")
  if (!existsSync(taxPath)) {
    return [
      {
        code: "placeholder_tax",
        message: `Required tax configuration file is missing at ${taxPath} (fails closed).`,
      },
    ]
  }

  try {
    const tax = JSON.parse(readFileSync(taxPath, "utf8")) as {
      placeholder?: boolean
      regions?: Array<{
        default_rate?: { placeholder?: boolean }
        provinces?: Array<{ placeholder?: boolean }>
      }>
    }
    const hasPlaceholderRegion = (tax.regions || []).some(
      (r) =>
        r.default_rate?.placeholder === true ||
        (r.provinces || []).some((p) => p.placeholder === true)
    )
    if (tax.placeholder === true || hasPlaceholderRegion) {
      return [
        {
          code: "placeholder_tax",
          message:
            "data/tax.json contains placeholder tax rates. Replace with real tax configuration or explicitly set ALLOW_PLACEHOLDER_TAX=1.",
        },
      ]
    }
  } catch (err) {
    return [
      {
        code: "placeholder_tax",
        message: `Unable to read ${taxPath}: ${errorMessage(err)}`,
      },
    ]
  }

  return []
}

function checkPlaceholderCosts(
  env: Record<string, string | undefined>,
  dataDir: string
): StartupConfigIssue[] {
  const switches = resolveProductionSafetySwitches(env)
  if (switches.ALLOW_PLACEHOLDER_COSTS) {
    return []
  }

  const placeholderFiles: string[] = []

  // F23: Fail closed if templates directory or supplier sources directory is missing
  const templatesDir = join(dataDir, "templates")
  if (!existsSync(templatesDir)) {
    return [
      {
        code: "placeholder_costs",
        message: `Required templates directory is missing at ${templatesDir} (fails closed).`,
      },
    ]
  }

  for (const file of readdirSync(templatesDir).sort()) {
    if (!file.endsWith(".json")) continue
    try {
      const parsed = JSON.parse(readFileSync(join(templatesDir, file), "utf8")) as {
        placeholder?: boolean
        pricing?: { placeholder?: boolean }
      }
      if (parsed.placeholder === true || parsed.pricing?.placeholder === true) {
        placeholderFiles.push(`templates/${file}`)
      }
    } catch {
      placeholderFiles.push(`templates/${file} (unreadable)`)
    }
  }

  const sourcesDir = join(dataDir, "suppliers", "sources")
  if (!existsSync(sourcesDir)) {
    return [
      {
        code: "placeholder_costs",
        message: `Required supplier sources directory is missing at ${sourcesDir} (fails closed).`,
      },
    ]
  }

  for (const file of readdirSync(sourcesDir).sort()) {
    if (!file.endsWith(".csv")) continue
    try {
      const rows = parse(readFileSync(join(sourcesDir, file), "utf8"), {
        columns: true,
        skip_empty_lines: true,
        trim: true,
      }) as Array<Record<string, string>>
      const activePlaceholderCount = rows.filter(
        (row) =>
          String(row.active || "true").toLowerCase() !== "false" &&
          String(row.placeholder || "").toLowerCase() === "true"
      ).length
      if (activePlaceholderCount > 0) {
        placeholderFiles.push(`suppliers/sources/${file} (${activePlaceholderCount} rows)`)
      }
    } catch {
      placeholderFiles.push(`suppliers/sources/${file} (unreadable)`)
    }
  }

  if (placeholderFiles.length > 0) {
    return [
      {
        code: "placeholder_costs",
        message: `Placeholder template or supplier costs found (${placeholderFiles.join(", ")}). Replace with real supplier rate cards or explicitly set ALLOW_PLACEHOLDER_COSTS=1.`,
      },
    ]
  }

  return []
}

function checkDemoDataEnv(env: Record<string, string | undefined>): StartupConfigIssue[] {
  const raw = nonEmpty(env.DEMO_DATA).toLowerCase()
  if (raw === "1" || raw === "true" || raw === "yes") {
    return [
      {
        code: "demo_data_enabled",
        message:
          "DEMO_DATA=1 is forbidden in production. Set DEMO_DATA=0 and run `pnpm demo:clear` before starting the server.",
      },
    ]
  }
  return []
}

export function checkDemoDataRowCounts(
  counts: Partial<Record<string, number>> | undefined
): StartupConfigIssue[] {
  if (!counts) return []
  const nonZero = Object.entries(counts)
    .filter(([, count]) => typeof count === "number" && Number.isFinite(count) && count > 0)
    .map(([table, count]) => `${table}=${Math.floor(count as number)}`)
  if (nonZero.length === 0) return []
  return [
    {
      code: "demo_data_rows",
      message: `Demo rows (is_demo=true) exist in the production database (${nonZero.join(", ")}). Run \`pnpm demo:clear\` to remove all demo data before starting in production.`,
    },
  ]
}

function isLocalhostHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase()
  return h === "localhost" || h === "127.0.0.1" || h === "::1" || h.endsWith(".localhost")
}

export function checkStoreAndAdminOrigins(
  env: Record<string, string | undefined>
): StartupConfigIssue[] {
  const issues: StartupConfigIssue[] = []
  const rawStoreUrl = nonEmpty(env.STORE_URL) || nonEmpty(env.STOREFRONT_URL)
  if (!rawStoreUrl) {
    issues.push({
      code: "invalid_store_url",
      message:
        "STORE_URL (or STOREFRONT_URL) is required in production and must be an https:// origin (unless localhost).",
    })
  } else {
    try {
      const parsed = new URL(rawStoreUrl)
      const local = isLocalhostHostname(parsed.hostname)
      if (parsed.protocol !== "https:" && !(local && parsed.protocol === "http:")) {
        issues.push({
          code: "invalid_store_url",
          message: `STORE_URL ("${rawStoreUrl}") must use https:// in production unless the domain is localhost.`,
        })
      }
    } catch {
      issues.push({
        code: "invalid_store_url",
        message: `STORE_URL ("${rawStoreUrl}") is not a valid URL.`,
      })
    }
  }

  const rawAdminUrl = nonEmpty(env.ADMIN_URL)
  if (rawAdminUrl) {
    try {
      const parsed = new URL(rawAdminUrl)
      const local = isLocalhostHostname(parsed.hostname)
      if (parsed.protocol !== "https:" && !(local && parsed.protocol === "http:")) {
        issues.push({
          code: "invalid_store_url",
          message: `ADMIN_URL ("${rawAdminUrl}") must use https:// in production unless the domain is localhost.`,
        })
      }
    } catch {
      issues.push({
        code: "invalid_store_url",
        message: `ADMIN_URL ("${rawAdminUrl}") is not a valid URL.`,
      })
    }
  }

  return issues
}

export function validateProductionStartupConfig(
  env: Record<string, string | undefined> = process.env,
  options: ValidateStartupConfigOptions = {}
): { ok: true; skipped: boolean } | { ok: false; issues: StartupConfigIssue[] } {
  if (!isProductionEnv(env)) {
    return { ok: true, skipped: true }
  }

  const dataDir = options.dataDir ? resolve(options.dataDir) : resolveRepoDataDir()
  const issues: StartupConfigIssue[] = [
    ...checkDefaultSecrets(env),
    ...checkStoreAndAdminOrigins(env),
    ...checkPaymentProviders(env),
    ...checkMail(env),
    ...checkDryRunFulfilment(env, dataDir),
    ...checkPlaceholderTax(env, dataDir),
    ...checkPlaceholderCosts(env, dataDir),
    ...checkDemoDataEnv(env),
    ...checkDemoDataRowCounts(options.demoRowCounts),
  ]

  if (issues.length > 0) {
    return { ok: false, issues }
  }
  return { ok: true, skipped: false }
}

export async function queryDemoRowCountsFromDatabase(
  env: Record<string, string | undefined> = process.env
): Promise<Record<string, number>> {
  const dbUrl = nonEmpty(env.DATABASE_URL)
  if (!dbUrl) {
    if (isProductionEnv(env)) {
      throw new ProductionConfigError([
        {
          code: "demo_data_rows",
          message: "DATABASE_URL is required in production to verify zero demo rows.",
        },
      ])
    }
    return {}
  }

  const req = createRequire(__filename)
  const frameworkPath = req.resolve("@medusajs/framework")
  const pgMod = req(req.resolve("pg", { paths: [frameworkPath] })) as {
    Client: new (opts: { connectionString: string }) => {
      connect(): Promise<void>
      query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>
      end(): Promise<void>
    }
  }

  const client = new pgMod.Client({ connectionString: dbUrl })
  await client.connect()
  try {
    const counts: Record<string, number> = {}
    for (const table of DEMO_DATA_TABLES) {
      const regRes = await client.query(`SELECT to_regclass($1) AS reg`, [`public.${table}`])
      if (!regRes.rows[0]?.reg) continue
      const colRes = await client.query(
        `SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = 'is_demo' LIMIT 1`,
        [table]
      )
      if (colRes.rows.length === 0) continue
      const countRes = await client.query(
        `SELECT COUNT(*)::int AS c FROM "${table}" WHERE is_demo = true AND deleted_at IS NULL`
      )
      counts[table] = Number(countRes.rows[0]?.c ?? 0)
    }
    return counts
  } finally {
    await client.end()
  }
}

export function isMigrationCommand(argv: readonly string[] = process.argv): boolean {
  return argv.some((arg) => arg === "db:migrate" || arg.includes("migrate"))
}

export async function assertProductionNoDemoRows(
  env: Record<string, string | undefined> = process.env,
  countProvider?: () => Promise<Partial<Record<string, number>>>
): Promise<void> {
  if (!isProductionEnv(env)) return
  if (isBuildPhase(process.argv, env) || isMigrationCommand(process.argv)) return

  const counts = countProvider ? await countProvider() : await queryDemoRowCountsFromDatabase(env)
  const issues = checkDemoDataRowCounts(counts)
  if (issues.length > 0) {
    throw new ProductionConfigError(issues)
  }
}

export function isBuildPhase(
  argv: readonly string[] = process.argv,
  env: Record<string, string | undefined> = process.env
): boolean {
  if (nonEmpty(env.MEDUSA_BUILD) === "1") return true
  return argv.some((arg) => arg === "build")
}

export function assertProductionStartupConfig(
  env: Record<string, string | undefined> = process.env,
  options: ValidateStartupConfigOptions = {}
): void {
  if (isProductionEnv(env) && options.logSwitches !== false) {
    for (const line of formatSafetySwitchLogLines(env)) {
      console.log(line)
    }
  }
  const result = validateProductionStartupConfig(env, options)
  if (!result.ok) {
    throw new ProductionConfigError(result.issues)
  }
}
