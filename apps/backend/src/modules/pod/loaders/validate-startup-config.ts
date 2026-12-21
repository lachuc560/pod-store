import {
  assertProductionNoDemoRows,
  assertProductionStartupConfig,
} from "../../../lib/startup-config"

/**
 * Enforces production startup safety invariants (non-default secrets, no manual-test
 * payment provider, no dry-run fulfilment unless ALLOW_DRY_FULFIL=1, no placeholder tax
 * or template/supplier costs unless explicitly allowed, separate Meilisearch keys,
 * DEMO_DATA=0, and zero is_demo rows in the database).
 */
export default async function validateStartupConfigLoader(): Promise<void> {
  assertProductionStartupConfig(process.env)
  await assertProductionNoDemoRows(process.env)
}
