import {
  applyOverrides,
  type PersonaliserConfig,
  type PersonaliserField,
  type PersonaliserOverridePatch,
  type PersonaliserOverrides,
  validatePersonaliserConfig,
} from "@pod-store/personalizer"

export type {
  PersonaliserConfig,
  PersonaliserField,
  PersonaliserOverridePatch,
  PersonaliserOverrides,
}

/**
 * Resolves a template's base personaliser_config with design overrides and embeds
 * templateHandle + templateVersion so the SHA-256 fingerprint covers every production input.
 * Validates the resolved config against the single shared runtime schema.
 */
export function resolvePersonaliserConfig(
  baseConfig: PersonaliserConfig | Record<string, unknown> | null | undefined,
  overrides: PersonaliserOverrides | Record<string, unknown> | null | undefined,
  templateHandle?: string,
  templateVersion?: number
): PersonaliserConfig | null {
  if (!baseConfig || typeof baseConfig !== "object" || Array.isArray(baseConfig)) {
    return null
  }
  const merged = applyOverrides(
    baseConfig as PersonaliserConfig,
    (overrides ?? null) as PersonaliserOverrides | null,
    templateHandle,
    templateVersion
  )

  const check = validatePersonaliserConfig(merged)
  if (!check.ok) {
    throw new Error(`Invalid resolved personalizer config: ${check.errors.join("; ")}`)
  }
  return check.config
}
