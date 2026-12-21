#!/usr/bin/env node
/**
 * Generates the pre-launch checklist for docs/DEPLOY.md by scanning the repository for:
 *  1. `"placeholder": true` entries in JSON files under data/
 *  2. Active `placeholder=true` rows in data/suppliers/sources/*.csv
 *  3. `DRAFT:` notices in data/pages/*.md and other data/ files
 *  4. Active `dry-run` suppliers in data/suppliers/suppliers.json
 *  5. Unverified supplier API mappings (`status: "UNVERIFIED"`) under apps/backend/src/modules/fulfil/adapters/
 *
 * Usage:
 *   node scripts/generate-launch-checklist.mjs            # print Markdown to stdout
 *   node scripts/generate-launch-checklist.mjs --write    # update docs/DEPLOY.md between markers
 *   node scripts/generate-launch-checklist.mjs --check    # exit non-zero if docs/DEPLOY.md is stale
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, "..")
const DEPLOY_DOC = join(ROOT, "docs", "DEPLOY.md")
const START_MARKER = "<!-- LAUNCH_CHECKLIST:START -->"
const END_MARKER = "<!-- LAUNCH_CHECKLIST:END -->"

function walkFiles(dir, predicate) {
  const out = []
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  )) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, predicate))
    } else if (predicate(full)) {
      out.push(full)
    }
  }
  return out
}

function collectJsonPlaceholders(node, jsonPath, hits) {
  if (Array.isArray(node)) {
    node.forEach((item, idx) => collectJsonPlaceholders(item, `${jsonPath}[${idx}]`, hits))
    return
  }
  if (node && typeof node === "object") {
    if (node.placeholder === true) {
      const label =
        typeof node.text === "string"
          ? node.text
          : typeof node.name === "string"
            ? node.name
            : typeof node.heading === "string"
              ? node.heading
              : typeof node.note === "string"
                ? node.note
                : typeof node.q === "string"
                  ? node.q
                  : typeof node.code === "string"
                    ? node.code
                    : ""
      hits.push({
        path: jsonPath || "$",
        label: label.slice(0, 90),
      })
    }
    for (const [k, v] of Object.entries(node)) {
      if (k === "placeholder") continue
      collectJsonPlaceholders(v, jsonPath ? `${jsonPath}.${k}` : k, hits)
    }
  }
}

function scanJsonPlaceholders() {
  const files = walkFiles(join(ROOT, "data"), (p) => p.endsWith(".json"))
  const results = []
  for (const file of files) {
    const rel = relative(ROOT, file).replace(/\\/g, "/")
    let parsed
    try {
      parsed = JSON.parse(readFileSync(file, "utf8"))
    } catch {
      continue
    }
    const hits = []
    collectJsonPlaceholders(parsed, "", hits)
    if (hits.length > 0) {
      results.push({ file: rel, hits })
    }
  }
  return results
}

function scanCsvPlaceholders() {
  const files = walkFiles(join(ROOT, "data", "suppliers", "sources"), (p) => p.endsWith(".csv"))
  const results = []
  for (const file of files) {
    const rel = relative(ROOT, file).replace(/\\/g, "/")
    const lines = readFileSync(file, "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
    if (lines.length < 2) continue
    const headers = lines[0].split(",").map((h) => h.trim())
    const phIdx = headers.indexOf("placeholder")
    const activeIdx = headers.indexOf("active")
    if (phIdx === -1) continue
    let placeholderRows = 0
    for (let i = 1; i < lines.length; i += 1) {
      const cols = lines[i].split(",").map((c) => c.trim())
      const isActive = activeIdx === -1 || cols[activeIdx]?.toLowerCase() !== "false"
      if (isActive && cols[phIdx]?.toLowerCase() === "true") {
        placeholderRows += 1
      }
    }
    if (placeholderRows > 0) {
      results.push({ file: rel, count: placeholderRows, totalRows: lines.length - 1 })
    }
  }
  return results
}

function scanDraftFiles() {
  const files = walkFiles(join(ROOT, "data"), (p) => p.endsWith(".md") || p.endsWith(".txt"))
  const results = []
  for (const file of files) {
    const rel = relative(ROOT, file).replace(/\\/g, "/")
    const lines = readFileSync(file, "utf8").split(/\r?\n/)
    lines.forEach((line, idx) => {
      if (/\bDRAFT:\s*/.test(line)) {
        results.push({ file: rel, line: idx + 1, text: line.trim() })
      }
    })
  }
  return results
}

function scanDryRunSuppliers() {
  const file = join(ROOT, "data", "suppliers", "suppliers.json")
  if (!existsSync(file)) return []
  const rows = JSON.parse(readFileSync(file, "utf8"))
  return (Array.isArray(rows) ? rows : [])
    .filter((s) => s.active !== false && (s.mode === "dry-run" || s.adapter_key === "dry-run"))
    .map((s) => ({ code: s.code, name: s.name, adapter_key: s.adapter_key, mode: s.mode }))
}

function scanUnverifiedMappings() {
  const adaptersDir = join(ROOT, "apps", "backend", "src", "modules", "fulfil", "adapters")
  const files = walkFiles(adaptersDir, (p) => p.endsWith(".ts") && !p.endsWith(".spec.ts"))
  const results = []
  const blockRe =
    /\{\s*area:\s*"([^"]+)"\s*,\s*field:\s*"([^"]+)"\s*,\s*assumed:\s*"([^"]+)"\s*,\s*status:\s*"UNVERIFIED"\s*,\s*note:\s*"([^"]+)"\s*,?\s*\}/gs

  for (const file of files) {
    const rel = relative(ROOT, file).replace(/\\/g, "/")
    const content = readFileSync(file, "utf8")
    const entries = []
    let match
    while ((match = blockRe.exec(content)) !== null) {
      entries.push({
        area: match[1],
        field: match[2],
        assumed: match[3],
        note: match[4],
      })
    }
    if (entries.length > 0) {
      results.push({ file: rel, entries })
    }
  }
  return results
}

function renderChecklistMarkdown() {
  const jsonPlaceholders = scanJsonPlaceholders()
  const csvPlaceholders = scanCsvPlaceholders()
  const drafts = scanDraftFiles()
  const drySuppliers = scanDryRunSuppliers()
  const unverified = scanUnverifiedMappings()

  const jsonCount = jsonPlaceholders.reduce((sum, item) => sum + item.hits.length, 0)
  const csvCount = csvPlaceholders.reduce((sum, item) => sum + item.count, 0)
  const unverifiedCount = unverified.reduce((sum, item) => sum + item.entries.length, 0)

  const lines = [
    START_MARKER,
    "<!-- Generated by scripts/generate-launch-checklist.mjs. Run `node scripts/generate-launch-checklist.mjs --write` to refresh. -->",
    "",
    "### 0. Needs the owner (waiting for owner inputs)",
    "",
    "- [ ] **Brand name and identity (needs the owner):** Replace the working \"POD Store\" name, domain, typography/visual polish, and draft store pages with the real gift brand identity.",
    "- [ ] **Real customer photos (needs the owner):** Collect genuine buyer photos and product-specific reviews once real orders ship (do not fabricate or substitute stock photos).",
    "- [ ] **Real payment provider transaction with webhook replay and refund (needs the owner):** Execute one real Stripe and/or PayPal transaction covering authorization/capture, order creation, duplicate completion, webhook replay, and refund.",
    "- [ ] **Real supplier order (needs the owner):** Place and verify one live or manual supplier order (with verified SKU rate cards and print asset delivery) before opening to public traffic.",
    "",
    `Summary of open launch blockers detected automatically: **${jsonCount} JSON placeholder item(s)**, **${csvCount} placeholder supplier cost row(s)**, **${drafts.length} DRAFT page(s)**, **${drySuppliers.length} dry-run supplier(s)**, and **${unverifiedCount} unverified supplier API mapping(s)**.`,
    "",
    "### 1. Placeholder JSON data (`\"placeholder\": true`)",
    "",
  ]

  if (jsonPlaceholders.length === 0) {
    lines.push("- None remaining.")
  } else {
    for (const group of jsonPlaceholders) {
      lines.push(`- [ ] \`${group.file}\` (${group.hits.length} item(s)):`)
      for (const hit of group.hits) {
        const suffix = hit.label ? ` -- ${hit.label}` : ""
        lines.push(`  - \`${hit.path}\`${suffix}`)
      }
    }
  }

  lines.push("", "### 2. Placeholder supplier rate cards (`placeholder=true` CSV rows)", "")
  if (csvPlaceholders.length === 0) {
    lines.push("- None remaining.")
  } else {
    for (const item of csvPlaceholders) {
      lines.push(
        `- [ ] \`${item.file}\`: ${item.count} of ${item.totalRows} active rows still marked \`placeholder=true\`. Replace with verified supplier SKUs, costs, production days, and ship-from countries.`
      )
    }
  }

  lines.push("", "### 3. Draft store pages (`DRAFT:`)", "")
  if (drafts.length === 0) {
    lines.push("- None remaining.")
  } else {
    for (const item of drafts) {
      lines.push(`- [ ] \`${item.file}\` (line ${item.line}): \`${item.text}\``)
    }
  }

  lines.push("", "### 4. Active dry-run suppliers (`data/suppliers/suppliers.json`)", "")
  if (drySuppliers.length === 0) {
    lines.push("- None remaining.")
  } else {
    for (const s of drySuppliers) {
      lines.push(
        `- [ ] Supplier \`${s.code}\` (${s.name}): currently \`adapter_key=${s.adapter_key}\`, \`mode=${s.mode}\`. Switch to \`live\` or \`manual\`, or deactivate before disabling \`ALLOW_DRY_FULFIL\`.`
      )
    }
  }

  lines.push("", "### 5. Unverified supplier API mappings (`UNVERIFIED`)", "")
  if (unverified.length === 0) {
    lines.push("- None remaining.")
  } else {
    for (const group of unverified) {
      lines.push(`- [ ] \`${group.file}\` (${group.entries.length} unverified field(s)/endpoint(s)):`)
      for (const entry of group.entries) {
        lines.push(`  - \`[${entry.area}] ${entry.field}\` (assumed: \`${entry.assumed}\`)`)
      }
    }
  }

  lines.push(
    "",
    "### 6. Owner infrastructure and security items required before the first paid order",
    "",
    "- [ ] **Money is captured only after the order exists (Stripe & PayPal):** Keep `capture: false` for Stripe in `apps/backend/src/lib/payment-config.ts`. The card is authorized at checkout and `lib/capture-payments.ts` captures it once the order is created; PayPal captures when the order is created. Do not switch Stripe to automatic capture: a failed order would then charge the shopper. Confirm in the Stripe and PayPal dashboards that one test order reaches `captured`.",
    "- [ ] **Demo data disabled and cleared (`DEMO_DATA=0` & zero `is_demo` rows):** Verify `DEMO_DATA=0` in `infra/.env.prod` and run `pnpm demo:status` to confirm `0` demo rows across `pod_review`, `pod_review_photo`, `pod_review_helpful_vote`, `pod_storefront_event`, and `pod_product_order_counter` (run `pnpm demo:clear` if any exist). Production start-up refuses to boot with `DEMO_DATA=1` or any remaining `is_demo` row.",
    "- [ ] **F25 (Secret manager and per-service credentials):** Revisit when a production host is chosen; currently `infra/.env.prod` is mode `600` on disk and shared across services.",
    "- [ ] **F27 (Signed asset link lifetime and rotation policy):** Finalize link lifetime, rotation cadence, and revocation procedures beyond the T06 fix round before live supplier fulfilment.",
    "- [ ] **Medusa Admin MFA and login throttling:** Enable MFA and login rate limiting on the chosen Medusa admin auth plugin before exposing `ADMIN_DOMAIN` beyond a VPN or narrow IP allow-list.",
    "- [ ] **Off-site encrypted backups, alerting destinations, and real Ubuntu VM rehearsal:** Configure encrypted off-site backup storage (`BACKUP_S3_BUCKET` with server-side or client-side encryption), wire monitoring alerts (`scripts/uptime-check.sh`), and rehearse a full clean deploy + restore on a disposable Ubuntu VM before accepting the first paid order.",
    "",
    END_MARKER
  )
  return lines.join("\n")
}

const args = new Set(process.argv.slice(2))
const generated = renderChecklistMarkdown()

if (args.has("--write")) {
  if (!existsSync(DEPLOY_DOC)) {
    console.error(`FAIL  ${DEPLOY_DOC} does not exist.`)
    process.exit(1)
  }
  const current = readFileSync(DEPLOY_DOC, "utf8")
  const startIdx = current.indexOf(START_MARKER)
  const endIdx = current.indexOf(END_MARKER)
  let updated
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    updated =
      current.slice(0, startIdx) +
      generated +
      current.slice(endIdx + END_MARKER.length)
  } else {
    updated = `${current.trimEnd()}\n\n${generated}\n`
  }
  writeFileSync(DEPLOY_DOC, updated, "utf8")
  console.log("CHECKLIST: WROTE docs/DEPLOY.md")
} else if (args.has("--check")) {
  if (!existsSync(DEPLOY_DOC)) {
    console.error(`FAIL  ${DEPLOY_DOC} does not exist.`)
    process.exit(1)
  }
  const current = readFileSync(DEPLOY_DOC, "utf8")
  const startIdx = current.indexOf(START_MARKER)
  const endIdx = current.indexOf(END_MARKER)
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    console.error("FAIL  docs/DEPLOY.md is missing LAUNCH_CHECKLIST markers.")
    process.exit(1)
  }
  const existingBlock = current.slice(startIdx, endIdx + END_MARKER.length)
  if (existingBlock !== generated) {
    console.error(
      "FAIL  docs/DEPLOY.md launch checklist is stale. Run `node scripts/generate-launch-checklist.mjs --write`."
    )
    process.exit(1)
  }
  console.log("CHECKLIST: UP TO DATE")
} else {
  process.stdout.write(`${generated}\n`)
}
