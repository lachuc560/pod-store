#!/usr/bin/env node
/**
 * Prints the top real (non-demo, non-bot) search terms from pod_storefront_event
 * so the shop owner can review and curate data/trending.json manually.
 * This script is strictly read-only and never writes data/trending.json.
 */
import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = dirname(fileURLToPath(import.meta.url))
export const ROOT_DIR = resolve(__dirname, "../..")

export function extractQueryFromEventRow(row) {
  if (!row || typeof row !== "object") return null
  const meta = row.metadata && typeof row.metadata === "object" ? row.metadata : {}
  const candidates = [meta.query, meta.q, meta.search_term, meta.term]
  for (const val of candidates) {
    if (typeof val === "string" && val.trim()) {
      return val.trim()
    }
  }
  if (typeof row.path === "string" && row.path.includes("?")) {
    try {
      const parsed = new URL(row.path, "http://localhost")
      const q = parsed.searchParams.get("q")
      if (q && q.trim()) return q.trim()
    } catch {
      // Ignore malformed path
    }
  }
  return null
}

/**
 * Aggregates real search event rows into ranked normalized search term counts.
 * Ignores demo rows, bot rows, and empty/1-char queries.
 */
export function aggregateSearchTerms(rows, limit = 20) {
  const counts = new Map()
  for (const row of rows || []) {
    if (!row || row.is_bot || row.is_demo) continue
    if (row.event_name && row.event_name !== "search") continue
    const raw = extractQueryFromEventRow(row)
    if (!raw) continue
    const normalized = raw.toLowerCase().replace(/\s+/g, " ").trim()
    if (normalized.length < 2 || normalized.length > 80) continue
    counts.set(normalized, (counts.get(normalized) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([term, count]) => ({ term, count }))
    .sort((a, b) => b.count - a.count || a.term.localeCompare(b.term))
    .slice(0, Math.max(1, Math.min(100, Math.floor(limit))))
}

function loadDatabaseUrl(baseEnv = process.env, rootDir = ROOT_DIR) {
  if (baseEnv.DATABASE_URL && baseEnv.DATABASE_URL.trim()) {
    return baseEnv.DATABASE_URL.trim()
  }
  const envPath = join(rootDir, "apps", "backend", ".env")
  if (!existsSync(envPath)) return ""
  const lines = readFileSync(envPath, "utf8").split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#")) continue
    const idx = trimmed.indexOf("=")
    if (idx <= 0) continue
    if (trimmed.slice(0, idx).trim() === "DATABASE_URL") {
      return trimmed
        .slice(idx + 1)
        .trim()
        .replace(/^['"]|['"]$/g, "")
    }
  }
  return ""
}

function loadPgClient() {
  const req = createRequire(import.meta.url)
  const frameworkPath = req.resolve("@medusajs/framework", {
    paths: [join(ROOT_DIR, "apps", "backend")],
  })
  const pg = req(req.resolve("pg", { paths: [frameworkPath] }))
  return pg.Client || pg.default?.Client
}

async function main() {
  const daysArgIdx = process.argv.indexOf("--days")
  const rawDays = daysArgIdx !== -1 ? Number(process.argv[daysArgIdx + 1]) : 30
  const days = Number.isFinite(rawDays) && rawDays >= 1 ? Math.min(365, Math.floor(rawDays)) : 30

  const limitArgIdx = process.argv.indexOf("--limit")
  const rawLimit = limitArgIdx !== -1 ? Number(process.argv[limitArgIdx + 1]) : 20
  const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(100, Math.floor(rawLimit)) : 20

  const databaseUrl = loadDatabaseUrl()
  if (!databaseUrl) {
    console.error("TRENDING SUGGEST ERROR: DATABASE_URL is not set.")
    process.exit(1)
  }

  const Client = loadPgClient()
  const client = new Client({ connectionString: databaseUrl })
  await client.connect()
  try {
    const reg = await client.query(`SELECT to_regclass('public.pod_storefront_event') AS reg`)
    if (!reg.rows[0]?.reg) {
      console.log("No pod_storefront_event table found. Nothing to suggest.")
      return
    }
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
    const res = await client.query(
      `
      SELECT event_name, path, metadata, is_bot, is_demo
      FROM "pod_storefront_event"
      WHERE deleted_at IS NULL
        AND event_name = 'search'
        AND is_bot = false
        AND is_demo = false
        AND occurred_at >= $1
      ORDER BY occurred_at DESC
      LIMIT 10000
      `,
      [cutoff]
    )

    const ranked = aggregateSearchTerms(res.rows, limit)
    console.log(`Top real search terms (last ${days} days, read-only; data/trending.json unchanged):`)
    if (ranked.length === 0) {
      console.log("  (no real search events recorded in this window)")
      return
    }
    for (const item of ranked) {
      console.log(`  ${String(item.count).padStart(4)}  ${item.term}`)
    }
  } finally {
    await client.end()
  }
}

const isDirectRun =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectRun) {
  main().catch((err) => {
    console.error(`TRENDING SUGGEST ERROR: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  })
}
