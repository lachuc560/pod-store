import { existsSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { validateCatalog } from "./validate.mjs"

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, "../..")
const BACKEND_DIR = resolve(REPO_ROOT, "apps/backend")
const DEFAULT_DATA_DIR = resolve(REPO_ROOT, "data")

const isLive = process.argv.includes("--live")
const isStrict = process.argv.includes("--strict")
const dirArgIdx = process.argv.indexOf("--data-dir")
const DATA_DIR =
  dirArgIdx !== -1 && process.argv[dirArgIdx + 1]
    ? resolve(process.argv[dirArgIdx + 1])
    : DEFAULT_DATA_DIR

const validation = validateCatalog(DATA_DIR, { strict: isStrict })
for (const warn of validation.warnings) {
  console.warn(`WARN: ${warn}`)
}
if (!validation.ok) {
  console.error(`CATALOG VALIDATION FAILED (${validation.errors.length} error(s)):`)
  for (const err of validation.errors) {
    console.error(`  - ${err}`)
  }
  process.exit(1)
}

const medusaBin = resolve(
  BACKEND_DIR,
  process.platform === "win32" ? "node_modules/.bin/medusa.cmd" : "node_modules/.bin/medusa"
)
const importScript = existsSync(resolve(BACKEND_DIR, "src/scripts/catalog-import.ts"))
  ? "./src/scripts/catalog-import.ts"
  : "./src/scripts/catalog-import.js"
const proc = spawnSync(medusaBin, ["exec", importScript], {
  cwd: BACKEND_DIR,
  shell: process.platform === "win32",
  env: {
    ...process.env,
    CI: "1",
    CATALOG_IMPORT_LIVE: isLive ? "1" : "0",
    CATALOG_DATA_DIR: DATA_DIR,
  },
  encoding: "utf8",
  maxBuffer: 20 * 1024 * 1024,
})

const combinedOut = `${proc.stdout || ""}${proc.stderr ? `\n${proc.stderr}` : ""}`
const lines = combinedOut.split(/\r?\n/)
let importSummaryLine = null
for (const line of lines) {
  if (/^IMPORT: created=\d+ updated=\d+ unchanged=\d+ deactivated=\d+$/.test(line.trim())) {
    importSummaryLine = line.trim()
  }
}

// Print logs cleanly and ensure the exact summary line is always the final line on stdout
for (const line of lines) {
  if (line.trim() === importSummaryLine) continue
  if (line.trim() !== "") {
    process.stdout.write(`${line}\n`)
  }
}

if (proc.status !== 0) {
  console.error(`Catalog import failed with exit code ${proc.status ?? 1}`)
  process.exit(proc.status ?? 1)
}

if (!importSummaryLine) {
  console.error("Catalog import did not emit IMPORT summary line")
  process.exit(1)
}

console.log(importSummaryLine)
