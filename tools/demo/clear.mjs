#!/usr/bin/env node
/**
 * Deletes every `is_demo = true` row across all social-proof tables and refreshes
 * Meilisearch ratings, badges, and storefront caches.
 */
import {
  clearDemoRows,
  formatDemoStatusTable,
  getDemoStatus,
  loadBackendEnvDefaults,
  refreshSearchAndStorefront,
  withPgClient,
} from "./lib.mjs"

async function main() {
  const env = loadBackendEnvDefaults(process.env)
  if (!env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not set.")
  }

  const skipRefresh = process.argv.includes("--no-refresh")

  const { deleted, statusRows } = await withPgClient(env.DATABASE_URL, async (client) => {
    const del = await clearDemoRows(client)
    const rows = await getDemoStatus(client)
    return { deleted: del, statusRows: rows }
  })

  const summary = Object.entries(deleted)
    .map(([t, n]) => `${t}=${n}`)
    .join(" ")
  console.log(`DEMO_CLEAR: deleted ${summary}`)

  if (!skipRefresh) {
    await refreshSearchAndStorefront(env, { demoDataFlag: "0" })
  }

  console.log(formatDemoStatusTable(statusRows))
}

main().catch((err) => {
  console.error(`DEMO_CLEAR ERROR: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
