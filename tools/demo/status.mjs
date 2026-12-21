#!/usr/bin/env node
/**
 * Prints demo (`is_demo = true`) and non-demo (`is_demo = false`) row counts
 * for every social-proof table.
 */
import {
  formatDemoStatusTable,
  getDemoStatus,
  loadBackendEnvDefaults,
  withPgClient,
} from "./lib.mjs"

async function main() {
  const env = loadBackendEnvDefaults(process.env)
  if (!env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not set.")
  }

  const statusRows = await withPgClient(env.DATABASE_URL, async (client) => {
    return await getDemoStatus(client)
  })

  console.log(formatDemoStatusTable(statusRows))
}

main().catch((err) => {
  console.error(`DEMO_STATUS ERROR: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
