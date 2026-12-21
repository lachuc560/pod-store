import { DryRunFulfilAdapter } from "./dry-run"
import { ManualFulfilAdapter } from "./manual"
import {
  isMerchizeConfigured,
  MERCHIZE_REQUIRED_ENV_VARS,
  MerchizeFulfilAdapter,
} from "./merchize"
import type { FulfilAdapter, FulfilAdapterCapabilities, SupplierMode } from "./types"

export interface AdapterRegistration {
  key: string
  label: string
  requiredEnvVars: readonly string[]
  isConfigured: (env: Record<string, string | undefined>) => boolean
  create: (env: Record<string, string | undefined>) => FulfilAdapter
}

export interface ResolvedSupplierAdapter {
  configuredKey: string
  mode: SupplierMode
  effectiveKey: string
  keyConfigured: boolean
  isDryRunFallback: boolean
  adapter: FulfilAdapter
}

export class SupplierNotConfiguredError extends Error {
  readonly code = "supplier_not_configured"
  readonly supplierAdapterKey: string
  constructor(adapterKey: string, missingVars: readonly string[]) {
    super(
      `supplier_not_configured: live adapter "${adapterKey}" is missing required credentials (${missingVars.join(", ")}).`
    )
    this.name = "SupplierNotConfiguredError"
    this.supplierAdapterKey = adapterKey
  }
}

const registry = new Map<string, AdapterRegistration>()

export function registerFulfilAdapter(registration: AdapterRegistration): void {
  registry.set(registration.key, registration)
}

export function unregisterFulfilAdapter(key: string): void {
  registry.delete(key)
}

export function registerDefaultFulfilAdapters(): void {
  if (!registry.has("dry-run")) {
    registerFulfilAdapter({
      key: "dry-run",
      label: "Dry-Run Simulator",
      requiredEnvVars: [],
      isConfigured: () => true,
      create: (env) => new DryRunFulfilAdapter({ env }),
    })
  }
  if (!registry.has("manual")) {
    registerFulfilAdapter({
      key: "manual",
      label: "Manual CSV & Print Bundle",
      requiredEnvVars: [],
      isConfigured: () => true,
      create: (env) => new ManualFulfilAdapter({ env }),
    })
  }
  if (!registry.has("merchize")) {
    registerFulfilAdapter({
      key: "merchize",
      label: "Merchize API",
      requiredEnvVars: MERCHIZE_REQUIRED_ENV_VARS,
      isConfigured: (env) => isMerchizeConfigured(env),
      create: (env) => new MerchizeFulfilAdapter({}, env),
    })
  }
}

registerDefaultFulfilAdapters()

export function listRegisteredAdapterKeys(): string[] {
  registerDefaultFulfilAdapters()
  return [...registry.keys()]
}

export function getAdapterRegistration(key: string): AdapterRegistration | null {
  registerDefaultFulfilAdapters()
  return registry.get(key) || null
}

/**
 * Item 9 (R10, R11): Explicit adapter choice based on `supplier.mode` (`dry-run` | `manual` | `live`).
 * Missing credentials NEVER silently fall back to dry-run for a `live` supplier — they throw
 * `SupplierNotConfiguredError` (`supplier_not_configured`).
 */
export function resolveSupplierRuntimeAdapter(
  configuredKey: string,
  env: Record<string, string | undefined> = process.env,
  overrides?: {
    mode?: SupplierMode
    adapterOverrides?: Record<string, FulfilAdapter>
    dryRunLogDir?: string
  }
): ResolvedSupplierAdapter {
  registerDefaultFulfilAdapters()

  const mode: SupplierMode =
    overrides?.mode ??
    (configuredKey === "manual"
      ? "manual"
      : configuredKey === "dry-run"
        ? "dry-run"
        : "live")

  if (overrides?.adapterOverrides?.[configuredKey]) {
    const custom = overrides.adapterOverrides[configuredKey]
    const caps = custom.capabilities()
    return {
      configuredKey,
      mode,
      effectiveKey: custom.key,
      keyConfigured: !caps.is_dry_run,
      isDryRunFallback: false,
      adapter: custom,
    }
  }

  if (mode === "dry-run") {
    const adapter =
      overrides?.adapterOverrides?.["dry-run"] ??
      new DryRunFulfilAdapter({ logDir: overrides?.dryRunLogDir, env })
    return {
      configuredKey,
      mode: "dry-run",
      effectiveKey: "dry-run",
      keyConfigured: false,
      isDryRunFallback: false,
      adapter,
    }
  }

  if (mode === "manual") {
    const adapter =
      overrides?.adapterOverrides?.["manual"] ??
      new ManualFulfilAdapter({ logDir: overrides?.dryRunLogDir, env })
    return {
      configuredKey,
      mode: "manual",
      effectiveKey: "manual",
      keyConfigured: true,
      isDryRunFallback: false,
      adapter,
    }
  }

  // mode === "live"
  const reg = registry.get(configuredKey)
  if (!reg) {
    throw new Error(`Unknown fulfillment adapter key: "${configuredKey}"`)
  }

  const requiresKeys = reg.requiredEnvVars.length > 0
  const keyConfigured = reg.isConfigured(env)

  if (requiresKeys && !keyConfigured) {
    // NEVER silently fall back to dry-run for a live supplier!
    throw new SupplierNotConfiguredError(configuredKey, reg.requiredEnvVars)
  }

  const adapter = reg.create(env)
  return {
    configuredKey,
    mode: "live",
    effectiveKey: adapter.key,
    keyConfigured,
    isDryRunFallback: false,
    adapter,
  }
}

export function describeAdapterKeyStatus(
  configuredKey: string,
  env: Record<string, string | undefined> = process.env,
  mode?: SupplierMode
): {
  configured_key: string
  mode: SupplierMode
  effective_key: string
  requires_key: boolean
  key_status: "set" | "not_set" | "not_required"
  required_env_vars: string[]
  capabilities?: FulfilAdapterCapabilities
} {
  registerDefaultFulfilAdapters()
  const effectiveMode: SupplierMode =
    mode ??
    (configuredKey === "manual"
      ? "manual"
      : configuredKey === "dry-run"
        ? "dry-run"
        : "live")

  const reg = registry.get(configuredKey)
  if (!reg) {
    return {
      configured_key: configuredKey,
      mode: effectiveMode,
      effective_key: "unknown",
      requires_key: false,
      key_status: "not_set",
      required_env_vars: [],
    }
  }
  const requiresKey = reg.requiredEnvVars.length > 0
  const configured = reg.isConfigured(env)
  const effectiveKey =
    effectiveMode === "dry-run"
      ? "dry-run"
      : effectiveMode === "manual"
        ? "manual"
        : configured
          ? configuredKey
          : "unconfigured"
  return {
    configured_key: configuredKey,
    mode: effectiveMode,
    effective_key: effectiveKey,
    requires_key: requiresKey,
    key_status: !requiresKey ? "not_required" : configured ? "set" : "not_set",
    required_env_vars: [...reg.requiredEnvVars],
  }
}
