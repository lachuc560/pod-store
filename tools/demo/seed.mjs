#!/usr/bin/env node
/**
 * Deterministically seeds development-only demo social proof (reviews, review photos,
 * helpful votes, storefront events, and order-line counters) with `is_demo = true`,
 * then refreshes Meilisearch ratings, badges, and storefront caches.
 *
 * Refuses to run in production or against any non-local database URL.
 */
import {
  assertSafeDemoEnvironment,
  buildDemoDataset,
  fetchPublishedProducts,
  formatDemoStatusTable,
  getDemoStatus,
  insertDemoDataset,
  loadBackendEnvDefaults,
  refreshSearchAndStorefront,
  withPgClient,
} from "./lib.mjs"

async function main() {
  const env = loadBackendEnvDefaults(process.env)
  assertSafeDemoEnvironment(env)

  const skipRefresh = process.argv.includes("--no-refresh")

  const statusRows = await withPgClient(env.DATABASE_URL, async (client) => {
    const products = await fetchPublishedProducts(client)
    if (products.length === 0) {
      throw new Error("No published POD products found. Run catalog import first.")
    }
    const dataset = buildDemoDataset(products)
    await insertDemoDataset(client, dataset)
    console.log(
      `DEMO_SEED: inserted reviews=${dataset.reviews.length} photos=${dataset.reviewPhotos.length} helpful_votes=${dataset.helpfulVotes.length} events=${dataset.events.length} order_counters=${dataset.orderCounters.length}`
    )
    return await getDemoStatus(client)
  })

  if (!skipRefresh) {
    await refreshSearchAndStorefront(env, { demoDataFlag: "1" })
  }

  console.log(formatDemoStatusTable(statusRows))
}

main().catch((err) => {
  console.error(`DEMO_SEED ERROR: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
