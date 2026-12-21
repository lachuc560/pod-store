import { errorMessage } from "../../lib/error-message"
import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"

export interface SupplySourceCandidate {
  id?: string
  template_handle: string
  variant_key: string
  supplier_code: string
  supplier_sku: string
  cost_minor: number
  currency: string
  production_days_min: number
  production_days_max: number
  ship_from_country: string
  destination_countries: string[]
  priority: number
  active: boolean
  supplier_active?: boolean
  placeholder: boolean
}

export interface SelectSupplySourceInput {
  templateHandle: string
  variantKey: string
  destinationCountry?: string
  excludeSupplierCodes?: string[]
  preferredSupplierCode?: string | null
}

export type RoutingSortKey =
  | "priority_asc"
  | "cost_minor_asc"
  | "domestic_desc"
  | "production_min_asc"
  | "supplier_code_asc"
  | "ship_from_asc"
  | "source_id_asc"

export const ALLOWED_ROUTING_SORT_KEYS: ReadonlySet<string> = new Set<RoutingSortKey>([
  "priority_asc",
  "cost_minor_asc",
  "domestic_desc",
  "production_min_asc",
  "supplier_code_asc",
  "ship_from_asc",
  "source_id_asc",
])

export interface RoutingRuleMatch {
  ship_from_equals_destination?: boolean
  max_priority?: number
  template_handles?: string[]
  destination_countries?: string[]
  supplier_codes?: string[]
}

export interface RoutingRule {
  id: string
  description: string
  match?: RoutingRuleMatch
  sort?: RoutingSortKey[]
}

export interface RoutingConfig {
  version: number
  description?: string
  rules: RoutingRule[]
}

export interface RoutingDecision<T extends SupplySourceCandidate = SupplySourceCandidate> {
  source: T | null
  matchedRuleId: string | null
  rulesVersion: number
  decidedAt: string
  reason: string
  eligibleCount: number
  alternatives: T[]
}

export class RoutingConfigError extends Error {
  readonly code = "invalid_routing_config"
  constructor(message: string) {
    super(message)
    this.name = "RoutingConfigError"
  }
}

let cachedRoutingPath: string | null = null
let cachedRoutingConfig: RoutingConfig | null = null

function resolveDefaultRoutingPath(): string {
  const cwd = process.cwd()
  if (cwd.replace(/\\/g, "/").endsWith("apps/backend")) {
    return resolve(cwd, "../../data/suppliers/routing.json")
  }
  return resolve(cwd, "data/suppliers/routing.json")
}

export function validateRoutingConfigObject(raw: unknown, filePath: string): RoutingConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new RoutingConfigError(`Invalid routing config at ${filePath}: root must be an object.`)
  }
  const obj = raw as Record<string, unknown>
  if (
    typeof obj.version !== "number" ||
    !Number.isInteger(obj.version) ||
    obj.version < 1
  ) {
    throw new RoutingConfigError(
      `Invalid routing config at ${filePath}: version must be a positive integer.`
    )
  }
  if (!Array.isArray(obj.rules) || obj.rules.length === 0) {
    throw new RoutingConfigError(
      `Invalid routing config at ${filePath}: rules must be a non-empty array.`
    )
  }

  const seenIds = new Set<string>()
  const rules: RoutingRule[] = []
  for (let i = 0; i < obj.rules.length; i += 1) {
    const r = obj.rules[i] as Record<string, unknown> | null
    if (!r || typeof r !== "object" || Array.isArray(r)) {
      throw new RoutingConfigError(
        `Invalid routing config at ${filePath}: rules[${i}] must be an object.`
      )
    }
    if (typeof r.id !== "string" || !r.id.trim()) {
      throw new RoutingConfigError(
        `Invalid routing config at ${filePath}: rules[${i}].id must be a non-empty string.`
      )
    }
    if (seenIds.has(r.id)) {
      throw new RoutingConfigError(
        `Invalid routing config at ${filePath}: duplicate rule id "${r.id}".`
      )
    }
    seenIds.add(r.id)

    if (r.sort !== undefined) {
      if (!Array.isArray(r.sort) || r.sort.length === 0) {
        throw new RoutingConfigError(
          `Invalid routing config at ${filePath}: rules[${i}].sort must be a non-empty array.`
        )
      }
      for (const k of r.sort) {
        if (typeof k !== "string" || !ALLOWED_ROUTING_SORT_KEYS.has(k)) {
          throw new RoutingConfigError(
            `Invalid routing config at ${filePath}: rules[${i}].sort contains invalid key "${String(k)}".`
          )
        }
      }
    }

    if (
      r.match !== undefined &&
      (typeof r.match !== "object" || r.match === null || Array.isArray(r.match))
    ) {
      throw new RoutingConfigError(
        `Invalid routing config at ${filePath}: rules[${i}].match must be an object.`
      )
    }

    rules.push({
      id: r.id.trim(),
      description: typeof r.description === "string" ? r.description : "",
      match: r.match as RoutingRuleMatch | undefined,
      sort: r.sort as RoutingSortKey[] | undefined,
    })
  }

  return {
    version: obj.version,
    description: typeof obj.description === "string" ? obj.description : undefined,
    rules,
  }
}

/**
 * Item 16 (R45): Strictly loads and validates `data/suppliers/routing.json`.
 * NEVER falls back to built-in rules when missing or invalid.
 */
export function loadRoutingConfig(customFilePath?: string): RoutingConfig {
  const filePath = customFilePath ? resolve(customFilePath) : resolveDefaultRoutingPath()
  if (!customFilePath && cachedRoutingConfig && cachedRoutingPath === filePath) {
    return cachedRoutingConfig
  }
  if (!existsSync(filePath)) {
    throw new RoutingConfigError(
      `Missing required supplier routing configuration file: ${filePath}`
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"))
  } catch (err) {
    throw new RoutingConfigError(
      `Failed to parse routing configuration at ${filePath}: ${
        errorMessage(err)
      }`
    )
  }

  const cfg = validateRoutingConfigObject(parsed, filePath)
  if (!customFilePath) {
    cachedRoutingPath = filePath
    cachedRoutingConfig = cfg
  }
  return cfg
}

export function clearRoutingConfigCache(): void {
  cachedRoutingPath = null
  cachedRoutingConfig = null
}

function candidateSourceKey(c: SupplySourceCandidate): string {
  return String(c.id || `${c.supplier_code}:${c.supplier_sku}:${c.ship_from_country}`)
}

function compareLex(a: string, b: string): number {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

/**
 * Item 15 (R36): Full deterministic tie-break:
 * rule sort keys, then (priority, cost, supplier code, ship_from, source id).
 */
function compareCandidates(
  a: SupplySourceCandidate,
  b: SupplySourceCandidate,
  dest: string,
  sortKeys: RoutingSortKey[]
): number {
  const keys: RoutingSortKey[] =
    sortKeys.length > 0
      ? sortKeys
      : ["priority_asc", "cost_minor_asc", "supplier_code_asc", "ship_from_asc", "source_id_asc"]

  for (const key of keys) {
    let cmp = 0
    if (key === "priority_asc") {
      cmp = a.priority - b.priority
    } else if (key === "cost_minor_asc") {
      cmp = a.cost_minor - b.cost_minor
    } else if (key === "domestic_desc") {
      const aDom = a.ship_from_country.toUpperCase() === dest ? 0 : 1
      const bDom = b.ship_from_country.toUpperCase() === dest ? 0 : 1
      cmp = aDom - bDom
    } else if (key === "production_min_asc") {
      cmp = a.production_days_min - b.production_days_min
    } else if (key === "supplier_code_asc") {
      cmp = compareLex(a.supplier_code, b.supplier_code)
    } else if (key === "ship_from_asc") {
      cmp = compareLex(a.ship_from_country, b.ship_from_country)
    } else if (key === "source_id_asc") {
      cmp = compareLex(candidateSourceKey(a), candidateSourceKey(b))
    }
    if (cmp !== 0) return cmp
  }

  // Full deterministic tie-break (priority, cost, supplier code, source id, ship_from, sku)
  if (a.priority !== b.priority) return a.priority - b.priority
  if (a.cost_minor !== b.cost_minor) return a.cost_minor - b.cost_minor
  const supCmp = compareLex(a.supplier_code, b.supplier_code)
  if (supCmp !== 0) return supCmp
  const idCmp = compareLex(candidateSourceKey(a), candidateSourceKey(b))
  if (idCmp !== 0) return idCmp
  const shipCmp = compareLex(a.ship_from_country, b.ship_from_country)
  if (shipCmp !== 0) return shipCmp
  return compareLex(a.supplier_sku, b.supplier_sku)
}

function matchesRule(
  candidate: SupplySourceCandidate,
  rule: RoutingRule,
  dest: string
): boolean {
  const m = rule.match
  if (!m) return true
  if (
    m.ship_from_equals_destination === true &&
    candidate.ship_from_country.toUpperCase() !== dest
  ) {
    return false
  }
  if (typeof m.max_priority === "number" && candidate.priority > m.max_priority) {
    return false
  }
  if (
    Array.isArray(m.template_handles) &&
    m.template_handles.length > 0 &&
    !m.template_handles.includes(candidate.template_handle)
  ) {
    return false
  }
  if (
    Array.isArray(m.destination_countries) &&
    m.destination_countries.length > 0 &&
    !m.destination_countries.some((c) => c.toUpperCase() === dest)
  ) {
    return false
  }
  if (
    Array.isArray(m.supplier_codes) &&
    m.supplier_codes.length > 0 &&
    !m.supplier_codes.includes(candidate.supplier_code)
  ) {
    return false
  }
  return true
}

/**
 * Single canonical routing function for choosing a supply source for a variant + destination.
 * Evaluates rules from `data/suppliers/routing.json` and records matched rule, rules version,
 * decision time, and full deterministic tie-break.
 */
export function routeSupplySource<T extends SupplySourceCandidate>(
  sources: T[],
  input: SelectSupplySourceInput,
  routingConfig?: RoutingConfig
): RoutingDecision<T> {
  const config = routingConfig || loadRoutingConfig()
  const decidedAt = new Date().toISOString()
  const dest = String(input.destinationCountry || "US").trim().toUpperCase()
  const excluded = new Set((input.excludeSupplierCodes || []).map((s) => s.trim()))

  const eligible = sources.filter(
    (s) =>
      s.active === true &&
      s.supplier_active !== false &&
      !excluded.has(s.supplier_code) &&
      s.template_handle === input.templateHandle &&
      s.variant_key === input.variantKey &&
      Number.isInteger(s.cost_minor) &&
      s.cost_minor >= 0 &&
      Array.isArray(s.destination_countries) &&
      s.destination_countries.some((c) => String(c).toUpperCase() === dest)
  )

  if (eligible.length === 0) {
    return {
      source: null,
      matchedRuleId: null,
      rulesVersion: config.version,
      decidedAt,
      reason: `No eligible active supply source for ${input.templateHandle} (${input.variantKey}) shipping to ${dest}`,
      eligibleCount: 0,
      alternatives: [],
    }
  }

  // Manual re-route override: caller explicitly chose an eligible supplier
  if (input.preferredSupplierCode) {
    const preferred = eligible
      .filter((s) => s.supplier_code === input.preferredSupplierCode)
      .sort((a, b) =>
        compareCandidates(a, b, dest, [
          "domestic_desc",
          "priority_asc",
          "cost_minor_asc",
          "supplier_code_asc",
          "source_id_asc",
        ])
      )
    if (preferred.length > 0) {
      const winner = preferred[0]
      const alternatives = eligible.filter((s) => s !== winner)
      return {
        source: winner,
        matchedRuleId: "manual-reroute",
        rulesVersion: config.version,
        decidedAt,
        reason: `Manually routed to ${winner.supplier_code} (ship-from ${winner.ship_from_country}, priority ${winner.priority}, cost ${(winner.cost_minor / 100).toFixed(2)} ${winner.currency})`,
        eligibleCount: eligible.length,
        alternatives,
      }
    }
  }

  for (const rule of config.rules) {
    const matching = eligible.filter((c) => matchesRule(c, rule, dest))
    if (matching.length === 0) continue

    const sortKeys = rule.sort || [
      "priority_asc",
      "cost_minor_asc",
      "supplier_code_asc",
      "ship_from_asc",
      "source_id_asc",
    ]
    const sorted = [...matching].sort((a, b) => compareCandidates(a, b, dest, sortKeys))
    const winner = sorted[0]
    const alternatives = [...eligible]
      .filter((s) => s !== winner)
      .sort((a, b) => compareCandidates(a, b, dest, sortKeys))

    const domesticNote =
      winner.ship_from_country.toUpperCase() === dest
        ? `domestic ship-from ${winner.ship_from_country}`
        : `cross-border ship-from ${winner.ship_from_country} to ${dest}`

    return {
      source: winner,
      matchedRuleId: rule.id,
      rulesVersion: config.version,
      decidedAt,
      reason: `Rule "${rule.id}" (v${config.version}): selected ${winner.supplier_code} (${domesticNote}, priority ${winner.priority}, cost ${(winner.cost_minor / 100).toFixed(2)} ${winner.currency}) from ${eligible.length} eligible source(s)`,
      eligibleCount: eligible.length,
      alternatives,
    }
  }

  const sorted = [...eligible].sort((a, b) =>
    compareCandidates(a, b, dest, [
      "priority_asc",
      "cost_minor_asc",
      "supplier_code_asc",
      "ship_from_asc",
      "source_id_asc",
    ])
  )
  const winner = sorted[0]
  return {
    source: winner,
    matchedRuleId: "default-fallback",
    rulesVersion: config.version,
    decidedAt,
    reason: `Fallback (v${config.version}): selected ${winner.supplier_code} (ship-from ${winner.ship_from_country}, priority ${winner.priority}, cost ${(winner.cost_minor / 100).toFixed(2)} ${winner.currency})`,
    eligibleCount: eligible.length,
    alternatives: sorted.slice(1),
  }
}

export function selectSupplySourceFromList<T extends SupplySourceCandidate>(
  sources: T[],
  input: SelectSupplySourceInput,
  routingConfig?: RoutingConfig
): T | null {
  return routeSupplySource(sources, input, routingConfig).source
}

export function getRoutingFilePath(dataDir?: string): string {
  return dataDir ? join(dataDir, "suppliers/routing.json") : resolveDefaultRoutingPath()
}
