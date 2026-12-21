#!/usr/bin/env node
/**
 * Import genuine customer reviews from CSV files under data/reviews/import/*.csv.
 *
 * Dry run by default. Pass --live to write to the backend admin API.
 * Rows are imported as "pending" for moderation unless --approve is passed.
 * Idempotent by (source, external_id) so multiple reviews from one external order
 * both import and re-runs change nothing.
 * Photos must be local image files (copied into store storage on import); remote URLs are rejected.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

export const REQUIRED_COLUMNS = [
  "design_uid",
  "template",
  "rating",
  "title",
  "body",
  "author_name",
  "date",
  "source",
  "external_id",
  "source_url",
  "order_ref",
  "photo",
]

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/
const REMOTE_URL_RE = /^(?:https?:)?\/\//i

function hasValidImageMagic(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return false
  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true
  // PNG
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return true
  }
  // WebP
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return true
  }
  return false
}

export function parseCsv(text) {
  const cleaned = text.replace(/^\uFEFF/, "")
  const rows = []
  let row = []
  let field = ""
  let inQuotes = false

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          field += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
      continue
    }

    if (ch === '"') {
      inQuotes = true
    } else if (ch === ",") {
      row.push(field)
      field = ""
    } else if (ch === "\n") {
      row.push(field)
      rows.push(row)
      row = []
      field = ""
    } else if (ch === "\r") {
      if (cleaned[i + 1] === "\n") i += 1
      row.push(field)
      rows.push(row)
      row = []
      field = ""
    } else {
      field += ch
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field)
    rows.push(row)
  }

  return rows.filter((r) => r.some((cell) => cell.trim() !== ""))
}

export function buildIdempotencyKey(source, externalId) {
  const normSource = String(source || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
  const normExternalId = String(externalId || "").trim()
  return `import:${normSource}:${normExternalId}`
}

function normalizeHttpUrl(raw) {
  const trimmed = String(raw || "").trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null
    return parsed.toString()
  } catch {
    return null
  }
}

function resolveLocalPhotoFile(photoRef, baseDir, rootDir) {
  if (!photoRef) return null
  if (REMOTE_URL_RE.test(photoRef)) {
    return { error: "remote photo URLs are rejected; use a local image file" }
  }
  if (photoRef.includes("..") || photoRef.includes("\\")) {
    return { error: "photo path must not contain path traversal segments" }
  }

  // Case 1: repo public path like /img/foo.jpg -> apps/storefront/public/img/foo.jpg
  if (photoRef.startsWith("/img/")) {
    const publicPath = join(rootDir, "apps/storefront/public", photoRef.slice(1))
    if (existsSync(publicPath)) {
      return { localPath: publicPath }
    }
    return { error: `local photo file not found at ${photoRef}` }
  }

  // Case 2: local file path relative to the CSV import directory
  const candidate = resolve(baseDir, photoRef)
  const normBase = resolve(baseDir)
  if (!candidate.startsWith(normBase)) {
    return { error: "photo path must stay within the import directory" }
  }
  if (!existsSync(candidate)) {
    return { error: `local photo file not found: ${photoRef}` }
  }
  return { localPath: candidate }
}

export function validateReviewRow(rawRow, rowNumber, fileName, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date()
  const rootDir = options.rootDir
    ? resolve(options.rootDir)
    : resolve(fileURLToPath(new URL("../..", import.meta.url)))
  const baseDir = options.baseDir ? resolve(options.baseDir) : rootDir
  const errors = []
  const ctx = `${fileName}:${rowNumber}`

  const designUid = String(rawRow.design_uid ?? "").trim()
  const template = String(rawRow.template ?? "").trim()
  const rawRating = String(rawRow.rating ?? "").trim()
  const rating = Number(rawRating)
  const title = String(rawRow.title ?? "").trim().replace(/\s+/g, " ")
  const body = String(rawRow.body ?? "").trim()
  const authorName = String(rawRow.author_name ?? "").trim().replace(/\s+/g, " ")
  const dateStr = String(rawRow.date ?? "").trim()
  const source = String(rawRow.source ?? "").trim()
  const externalId = String(rawRow.external_id ?? "").trim()
  const rawSourceUrl = String(rawRow.source_url ?? "").trim()
  const orderRef = String(rawRow.order_ref ?? "").trim()
  const photo = String(rawRow.photo ?? "").trim()

  if (!designUid) errors.push(`${ctx}: design_uid is required`)
  if (!template) errors.push(`${ctx}: template is required`)

  if (!rawRating || !Number.isInteger(rating) || rating < 1 || rating > 5) {
    errors.push(`${ctx}: rating must be a whole number from 1 to 5`)
  }

  if (title.length < 2 || title.length > 120) {
    errors.push(`${ctx}: title must be between 2 and 120 characters`)
  }

  if (body.length < 5 || body.length > 2000) {
    errors.push(`${ctx}: body must be between 5 and 2000 characters`)
  }

  if (authorName.length < 1 || authorName.length > 80) {
    errors.push(`${ctx}: author_name must be between 1 and 80 characters`)
  }

  let isoDate = ""
  if (!dateStr || !ISO_DATE_RE.test(dateStr)) {
    errors.push(`${ctx}: date must be an ISO date (YYYY-MM-DD or ISO timestamp)`)
  } else {
    const parsedDate = new Date(dateStr)
    if (Number.isNaN(parsedDate.getTime())) {
      errors.push(`${ctx}: date "${dateStr}" is not a valid calendar date`)
    } else if (parsedDate.getTime() > now.getTime() + 24 * 60 * 60 * 1000) {
      errors.push(`${ctx}: date "${dateStr}" cannot be in the future`)
    } else {
      isoDate = parsedDate.toISOString()
    }
  }

  if (!source) {
    errors.push(`${ctx}: source is required`)
  }

  if (!externalId || externalId.length > 120) {
    errors.push(`${ctx}: external_id is required (1 to 120 characters)`)
  }

  let normalizedUrl = null
  if (rawSourceUrl) {
    normalizedUrl = normalizeHttpUrl(rawSourceUrl)
    if (!normalizedUrl) {
      errors.push(`${ctx}: source_url must be a valid http or https URL`)
    }
  }

  let localPhotoPath = null
  if (photo) {
    const resolvedPhoto = resolveLocalPhotoFile(photo, baseDir, rootDir)
    if (resolvedPhoto?.error) {
      errors.push(`${ctx}: ${resolvedPhoto.error}`)
    } else if (resolvedPhoto?.localPath) {
      const buf = readFileSync(resolvedPhoto.localPath)
      if (!hasValidImageMagic(buf)) {
        errors.push(`${ctx}: local photo file is not a valid JPEG, PNG, or WebP image`)
      } else {
        localPhotoPath = resolvedPhoto.localPath
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    record: {
      design_uid: designUid,
      template,
      rating,
      title,
      body,
      author_name: authorName,
      date: isoDate,
      source,
      external_id: externalId,
      source_url: normalizedUrl,
      order_ref: orderRef || null,
      photo: null,
      local_photo_path: localPhotoPath,
      idempotency_key: buildIdempotencyKey(source, externalId),
    },
  }
}

export function loadAndValidateReviewCsvDir(importDir, options = {}) {
  const absDir = resolve(importDir)
  if (!existsSync(absDir)) {
    return {
      files: [],
      rows: [],
      duplicatesInBatch: 0,
      errors: [`Import directory does not exist: ${absDir}`],
    }
  }

  const csvFiles = readdirSync(absDir)
    .filter((f) => f.toLowerCase().endsWith(".csv"))
    .sort()

  const errors = []
  const validRows = []
  const seenKeys = new Set()
  let duplicatesInBatch = 0

  for (const fileName of csvFiles) {
    const filePath = join(absDir, fileName)
    const content = readFileSync(filePath, "utf8")
    const parsed = parseCsv(content)
    if (parsed.length === 0) {
      errors.push(`${fileName}: CSV file is empty`)
      continue
    }

    const headers = parsed[0].map((h) => h.trim())
    const missingCols = REQUIRED_COLUMNS.filter((col) => !headers.includes(col))
    if (missingCols.length > 0) {
      errors.push(`${fileName}: missing required column(s): ${missingCols.join(", ")}`)
      continue
    }

    for (let i = 1; i < parsed.length; i += 1) {
      const cells = parsed[i]
      const rawObj = {}
      for (let c = 0; c < headers.length; c += 1) {
        rawObj[headers[c]] = cells[c] ?? ""
      }
      const checked = validateReviewRow(rawObj, i + 1, fileName, {
        ...options,
        baseDir: absDir,
      })
      if (!checked.ok) {
        errors.push(...checked.errors)
        continue
      }
      if (seenKeys.has(checked.record.idempotency_key)) {
        duplicatesInBatch += 1
        continue
      }
      seenKeys.add(checked.record.idempotency_key)
      validRows.push(checked.record)
    }
  }

  return {
    files: csvFiles,
    rows: validRows,
    duplicatesInBatch,
    errors,
  }
}

function readEnvFileValue(filePath, key) {
  if (!existsSync(filePath)) return ""
  const lines = readFileSync(filePath, "utf8").split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#")) continue
    const idx = trimmed.indexOf("=")
    if (idx <= 0) continue
    if (trimmed.slice(0, idx).trim() === key) {
      return trimmed
        .slice(idx + 1)
        .trim()
        .replace(/^['"]|['"]$/g, "")
    }
  }
  return ""
}

export async function importReviewsFromDir(options = {}) {
  const rootDir = resolve(fileURLToPath(new URL("../..", import.meta.url)))
  const dir = options.dir ? resolve(options.dir) : join(rootDir, "data/reviews/import")
  const live = options.live === true
  const approve = options.approve === true
  const fetchImpl = options.fetchImpl ?? fetch

  const validation = loadAndValidateReviewCsvDir(dir, { now: options.now, rootDir })
  if (validation.errors.length > 0) {
    return {
      ok: false,
      mode: live ? "live" : "dry-run",
      files: validation.files,
      validRows: validation.rows.length,
      created: 0,
      duplicates: validation.duplicatesInBatch,
      errors: validation.errors,
    }
  }

  if (!live || validation.rows.length === 0) {
    return {
      ok: true,
      mode: live ? "live" : "dry-run",
      files: validation.files,
      validRows: validation.rows.length,
      created: 0,
      duplicates: validation.duplicatesInBatch,
      targetStatus: approve ? "approved" : "pending",
      errors: [],
      rows: validation.rows,
    }
  }

  const backendUrl = (
    options.backendUrl ||
    process.env.MEDUSA_BACKEND_URL ||
    "http://localhost:59000"
  ).replace(/\/+$/, "")

  const backendEnvPath = join(rootDir, "apps/backend/.env")
  const adminEmail =
    options.adminEmail ||
    process.env.MEDUSA_ADMIN_EMAIL ||
    readEnvFileValue(backendEnvPath, "MEDUSA_ADMIN_EMAIL")
  const adminPassword =
    options.adminPassword ||
    process.env.MEDUSA_ADMIN_PASSWORD ||
    readEnvFileValue(backendEnvPath, "MEDUSA_ADMIN_PASSWORD")

  if (!adminEmail || !adminPassword) {
    return {
      ok: false,
      mode: "live",
      files: validation.files,
      validRows: validation.rows.length,
      created: 0,
      duplicates: validation.duplicatesInBatch,
      errors: [
        "MEDUSA_ADMIN_EMAIL and MEDUSA_ADMIN_PASSWORD must be configured for --live review import.",
      ],
    }
  }

  const authRes = await fetchImpl(`${backendUrl}/auth/user/emailpass`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: adminEmail, password: adminPassword }),
  })
  if (!authRes.ok) {
    return {
      ok: false,
      mode: "live",
      files: validation.files,
      validRows: validation.rows.length,
      created: 0,
      duplicates: validation.duplicatesInBatch,
      errors: [`Admin authentication failed with HTTP ${authRes.status}.`],
    }
  }
  const authPayload = await authRes.json()
  const token = authPayload?.token
  if (!token) {
    return {
      ok: false,
      mode: "live",
      files: validation.files,
      validRows: validation.rows.length,
      created: 0,
      duplicates: validation.duplicatesInBatch,
      errors: ["Admin authentication returned no token."],
    }
  }

  let created = 0
  let duplicates = validation.duplicatesInBatch
  const errors = []

  for (const row of validation.rows) {
    const photoFiles = []
    if (row.local_photo_path) {
      const content = readFileSync(row.local_photo_path)
      photoFiles.push({
        filename: basename(row.local_photo_path),
        content_base64: content.toString("base64"),
      })
    }

    const res = await fetchImpl(`${backendUrl}/admin/reviews`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        design_uid: row.design_uid,
        template: row.template,
        rating: row.rating,
        title: row.title,
        body: row.body,
        author_name: row.author_name,
        date: row.date,
        source: row.source,
        external_id: row.external_id,
        source_url: row.source_url,
        order_ref: row.order_ref,
        ...(photoFiles.length > 0 ? { photo_files: photoFiles } : {}),
        approve,
      }),
    })

    const payload = await res.json().catch(() => ({}))
    if (!res.ok) {
      errors.push(
        `Failed to import (${row.source}, ${row.external_id}): HTTP ${res.status} ${payload.error || ""}`.trim()
      )
      continue
    }
    if (payload.duplicate) {
      duplicates += 1
    } else {
      created += 1
    }
  }

  return {
    ok: errors.length === 0,
    mode: "live",
    files: validation.files,
    validRows: validation.rows.length,
    created,
    duplicates,
    targetStatus: approve ? "approved" : "pending",
    errors,
  }
}

function parseCliArgs(argv) {
  let live = false
  let approve = false
  let dir = null

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === "--live") {
      live = true
    } else if (arg === "--approve") {
      approve = true
    } else if (arg === "--dir" && argv[i + 1]) {
      dir = argv[i + 1]
      i += 1
    }
  }

  return { live, approve, dir }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  const args = parseCliArgs(process.argv.slice(2))
  const result = await importReviewsFromDir({
    dir: args.dir || undefined,
    live: args.live,
    approve: args.approve,
  })
  for (const err of result.errors) {
    console.error(`ERROR: ${err}`)
  }
  console.log(
    `REVIEW IMPORT (${result.mode}): files=${result.files.length} valid=${result.validRows} created=${result.created} duplicates=${result.duplicates} errors=${result.errors.length}`
  )
  process.exit(result.ok ? 0 : 1)
}
