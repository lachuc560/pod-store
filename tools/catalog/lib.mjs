import { openSync, closeSync, existsSync, readFileSync, readSync, realpathSync, statSync } from "node:fs"
import { isAbsolute, join, relative, resolve } from "node:path"
import { parse as parseCsvSync } from "csv-parse/sync"
import {
  applyOverrides as sharedApplyOverrides,
  validatePersonaliserConfig as sharedValidatePersonaliserConfig,
} from "../../packages/personalizer/dist/esm/index.js"

export const FORBIDDEN_TEMPLATE_SUPPLIER_KEYS = [
  "supplier",
  "supplier_code",
  "supplier_sku",
  "suppliers",
  "supply_sources",
  "ship_from",
  "ship_from_country",
  "production_days",
  "production_min",
  "production_max",
  "base_cost",
  "cost",
  "cost_minor",
]

export const REQUIRED_SOURCE_COLUMNS = [
  "template",
  "option_values",
  "supplier_sku",
  "cost",
  "currency",
  "production_min",
  "production_max",
  "ship_from",
  "destinations",
  "priority",
  "active",
  "placeholder",
]

export const ALLOWED_CURRENCIES = new Set(["USD", "GBP", "CAD", "AUD", "EUR", "VND"])
export const ALLOWED_ADAPTER_KEYS = new Set(["dry-run", "manual", "merchize"])
export const ALLOWED_SUPPLIER_MODES = new Set(["dry-run", "manual", "live"])
export const ALLOWED_PRINT_MODES = new Set(["art-and-text", "text-only"])
export const ALLOWED_ROUTING_SORT_KEYS = new Set([
  "priority_asc",
  "cost_minor_asc",
  "domestic_desc",
  "production_min_asc",
  "supplier_code_asc",
  "ship_from_asc",
  "source_id_asc",
])
export const ALLOWED_PERSONALISER_FIELD_TYPES = new Set([
  "text",
  "photo",
  "choice",
  "list",
  "count",
])

export const MAX_TEMPLATE_VARIANTS = 200
export const MAX_CSV_BYTES = 5 * 1024 * 1024
export const MAX_CSV_ROWS = 50_000

export function slugify(input) {
  return String(input)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

export function buildProductHandle(designUid, templateHandle) {
  return `${designUid}-${templateHandle}`
}

export function buildVariantSku(designUid, templateHandle, optionAxes, combo) {
  const parts = optionAxes.map((axis) => slugify(combo[axis.name]).toUpperCase())
  return `POD-${slugify(designUid).toUpperCase()}-${slugify(templateHandle).toUpperCase()}-${parts.join("-")}`
}

export function buildVariantKey(optionValues) {
  const entries = Object.entries(optionValues || {})
    .map(([k, v]) => [String(k).trim(), String(v).trim()])
    .sort(([a], [b]) => a.localeCompare(b))
  return entries.map(([k, v]) => `${k}=${v}`).join("|")
}

export function parseOptionValuesString(raw) {
  const result = {}
  const trimmed = String(raw || "").trim()
  if (!trimmed) return { ok: false, error: "empty option_values" }
  const parts = trimmed.split(";").map((s) => s.trim())
  if (parts.length === 0 || parts.some((p) => p === "")) {
    return { ok: false, error: `empty segment in option_values "${raw}"` }
  }
  for (const part of parts) {
    if (part.includes("|")) {
      return { ok: false, error: `option pair "${part}" must not contain "|"` }
    }
    const eqIdx = part.indexOf("=")
    if (eqIdx <= 0 || eqIdx === part.length - 1) {
      return { ok: false, error: `malformed option pair "${part}" (expected Axis=Value)` }
    }
    if (part.indexOf("=", eqIdx + 1) !== -1) {
      return { ok: false, error: `option pair "${part}" must not contain multiple "="` }
    }
    const axis = part.slice(0, eqIdx).trim()
    const value = part.slice(eqIdx + 1).trim()
    if (!axis || !value) {
      return { ok: false, error: `empty axis or value in "${part}"` }
    }
    if (axis in result) {
      return { ok: false, error: `duplicate option axis "${axis}"` }
    }
    result[axis] = value
  }
  return { ok: true, value: result }
}

export function countTemplateVariants(optionAxes) {
  if (!Array.isArray(optionAxes) || optionAxes.length === 0) return 0
  let total = 1
  for (const axis of optionAxes) {
    if (!axis || !Array.isArray(axis.values) || axis.values.length === 0) return 0
    total *= axis.values.length
    if (total > MAX_TEMPLATE_VARIANTS + 1) return total
  }
  return total
}

export function expandTemplateVariants(optionAxes) {
  if (!Array.isArray(optionAxes) || optionAxes.length === 0) {
    return []
  }
  let combos = [{}]
  for (const axis of optionAxes) {
    const next = []
    for (const combo of combos) {
      for (const value of axis.values) {
        next.push({ ...combo, [axis.name]: value })
      }
    }
    combos = next
  }
  return combos
}

export function parseStrictDecimalToMinor(raw) {
  const text = String(raw ?? "").trim()
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) {
    return {
      ok: false,
      error: `must be a positive decimal with at most 2 places (got "${raw}")`,
    }
  }
  const [wholePart, fracPart = ""] = text.split(".")
  const whole = Number.parseInt(wholePart, 10)
  const frac = Number.parseInt(fracPart.padEnd(2, "0"), 10)
  const minor = whole * 100 + frac
  if (!Number.isSafeInteger(minor) || minor <= 0) {
    return {
      ok: false,
      error: `must be a positive decimal with at most 2 places (got "${raw}")`,
    }
  }
  return { ok: true, value: minor }
}

export function computeVariantPrice(template, design, combo) {
  const basePrice =
    typeof design.price === "number" && Number.isFinite(design.price)
      ? design.price
      : template.pricing.base_price
  const deltas = template.pricing.option_deltas || {}
  let delta = 0
  for (const [axis, val] of Object.entries(combo)) {
    const axisDeltas = deltas[axis]
    if (axisDeltas && typeof axisDeltas[val] === "number") {
      delta += axisDeltas[val]
    }
  }
  const amount = Number((basePrice + delta).toFixed(2))
  const amountMinor = Math.round(amount * 100)
  const rawCompareAt =
    typeof design.compare_at_price === "number" && Number.isFinite(design.compare_at_price)
      ? Number((design.compare_at_price + delta).toFixed(2))
      : null
  return { amount, amountMinor, compareAt: rawCompareAt }
}

export function parseCsvFile(filePath, expectedHeaders = REQUIRED_SOURCE_COLUMNS) {
  const st = statSync(filePath)
  if (st.size > MAX_CSV_BYTES) {
    return {
      ok: false,
      errors: [`file exceeds maximum size of ${MAX_CSV_BYTES} bytes (got ${st.size})`],
      headers: [],
      rows: [],
    }
  }

  const raw = readFileSync(filePath, "utf8")
  let parsedRows
  try {
    parsedRows = parseCsvSync(raw, {
      columns: false,
      skip_empty_lines: true,
      trim: true,
      relax_column_count: false,
      relax_quotes: false,
      bom: true,
    })
  } catch (err) {
    const rowNum =
      err && typeof err === "object" && "lines" in err && typeof err.lines === "number"
        ? err.lines
        : 1
    return {
      ok: false,
      errors: [`row ${rowNum} column csv: ${err instanceof Error ? err.message : String(err)}`],
      headers: [],
      rows: [],
    }
  }

  if (parsedRows.length === 0) {
    return {
      ok: false,
      errors: ["row 1 column header: CSV file is empty"],
      headers: [],
      rows: [],
    }
  }

  const headers = parsedRows[0].map((h) => String(h).trim())
  const headerErrors = []
  const seenHeaders = new Set()
  for (const h of headers) {
    if (seenHeaders.has(h)) {
      headerErrors.push(`row 1 column ${h}: duplicate CSV column "${h}"`)
    }
    seenHeaders.add(h)
  }

  const expectedSet = new Set(expectedHeaders)
  for (const reqCol of expectedHeaders) {
    if (!seenHeaders.has(reqCol)) {
      headerErrors.push(`row 1 column ${reqCol}: missing required CSV column "${reqCol}"`)
    }
  }
  for (const h of headers) {
    if (!expectedSet.has(h)) {
      headerErrors.push(`row 1 column ${h}: unknown CSV column "${h}"`)
    }
  }

  const dataRowCount = parsedRows.length - 1
  if (dataRowCount > MAX_CSV_ROWS) {
    headerErrors.push(
      `row ${MAX_CSV_ROWS + 2} column csv: exceeds maximum ${MAX_CSV_ROWS} data rows (got ${dataRowCount})`
    )
    return { ok: false, errors: headerErrors, headers, rows: [] }
  }

  const rows = []
  for (let i = 1; i < parsedRows.length; i += 1) {
    const values = parsedRows[i]
    const record = {}
    for (let c = 0; c < headers.length; c += 1) {
      record[headers[c]] = values[c] ?? ""
    }
    rows.push({
      rowNumber: i + 1,
      values,
      record,
    })
  }

  return {
    ok: headerErrors.length === 0,
    errors: headerErrors,
    headers,
    rows,
  }
}

export function loadBlockedTerms(filePath) {
  const raw = readFileSync(filePath, "utf8")
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
}

export function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

export function findBlockedTerms(text, terms) {
  const matches = []
  const source = String(text || "")
  if (!source) return matches
  for (const term of terms) {
    const pattern = new RegExp(`(?<![A-Za-z0-9])${escapeRegex(term)}(?![A-Za-z0-9])`, "i")
    if (pattern.test(source)) {
      matches.push(term)
    }
  }
  return matches
}

export function validateImageFile(imgPath, dataDir) {
  if (typeof imgPath !== "string" || !imgPath.trim()) {
    return { ok: false, error: `invalid image path "${String(imgPath)}"` }
  }
  const clean = imgPath.trim()
  if (clean.startsWith("/") || isAbsolute(clean)) {
    return { ok: false, error: `image path "${imgPath}" must be relative inside data/img` }
  }
  const imgRoot = resolve(dataDir, "img")
  const resolved = resolve(dataDir, clean)
  const rel = relative(imgRoot, resolved)
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    return { ok: false, error: `image path "${imgPath}" escapes data/img` }
  }
  if (!existsSync(resolved)) {
    return { ok: false, error: `missing image "${imgPath}"` }
  }
  let st
  try {
    st = statSync(resolved)
  } catch {
    return { ok: false, error: `unreadable image "${imgPath}"` }
  }
  if (!st.isFile()) {
    return { ok: false, error: `image path "${imgPath}" is not a regular file` }
  }
  try {
    const realRoot = realpathSync(imgRoot)
    const realFile = realpathSync(resolved)
    const realRel = relative(realRoot, realFile)
    if (!realRel || realRel.startsWith("..") || isAbsolute(realRel)) {
      return { ok: false, error: `image path "${imgPath}" symlink escapes data/img` }
    }
  } catch {
    return { ok: false, error: `could not resolve real path for "${imgPath}"` }
  }

  const buf = Buffer.alloc(12)
  let bytesRead = 0
  let fd
  try {
    fd = openSync(resolved, "r")
    bytesRead = readSync(fd, buf, 0, 12, 0)
  } catch {
    return { ok: false, error: `could not read image "${imgPath}"` }
  } finally {
    if (fd !== undefined) closeSync(fd)
  }

  const isJpeg = bytesRead >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff
  const isPng =
    bytesRead >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  const isWebp =
    bytesRead >= 12 &&
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WEBP"

  if (!isJpeg && !isPng && !isWebp) {
    return {
      ok: false,
      error: `image "${imgPath}" is not a valid JPEG, PNG, or WebP file`,
    }
  }
  return { ok: true }
}

/**
 * Validates a design print artwork file under `data/print/`:
 * - relative path inside `data/print/` (no traversal, no symlink escape)
 * - valid PNG with transparency (colorType 4/6 or tRNS chunk)
 * - pixel dimensions >= minimum template print area (minWidthPx x minHeightPx)
 */
export function validatePrintArtFile(artPath, dataDir, minWidthPx = 1, minHeightPx = 1) {
  if (typeof artPath !== "string" || !artPath.trim()) {
    return { ok: false, error: `invalid print_art path "${String(artPath)}"` }
  }
  const clean = artPath.trim()
  if (clean.startsWith("/") || isAbsolute(clean)) {
    return { ok: false, error: `print_art path "${artPath}" must be relative inside data/print` }
  }
  if (!clean.toLowerCase().endsWith(".png")) {
    return { ok: false, error: `print_art "${artPath}" must be a .png file` }
  }
  const printRoot = resolve(dataDir, "print")
  const resolved = resolve(dataDir, clean)
  const rel = relative(printRoot, resolved)
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    return { ok: false, error: `print_art path "${artPath}" escapes data/print` }
  }
  if (!existsSync(resolved)) {
    return { ok: false, error: `missing print_art file "${artPath}"` }
  }
  let st
  try {
    st = statSync(resolved)
  } catch {
    return { ok: false, error: `unreadable print_art "${artPath}"` }
  }
  if (!st.isFile()) {
    return { ok: false, error: `print_art "${artPath}" is not a regular file` }
  }
  try {
    const realRoot = realpathSync(printRoot)
    const realFile = realpathSync(resolved)
    const realRel = relative(realRoot, realFile)
    if (!realRel || realRel.startsWith("..") || isAbsolute(realRel)) {
      return { ok: false, error: `print_art "${artPath}" symlink escapes data/print` }
    }
  } catch {
    return { ok: false, error: `could not resolve real path for print_art "${artPath}"` }
  }

  let data
  try {
    data = readFileSync(resolved)
  } catch {
    return { ok: false, error: `could not read print_art "${artPath}"` }
  }
  return inspectPrintArtPng(data, artPath, minWidthPx, minHeightPx)
}

/** Checks the PNG itself: format, transparency, pixel size and shape. */
export function inspectPrintArtPng(data, artPath, minWidthPx = 1, minHeightPx = 1) {
  const isPng =
    data.length >= 33 &&
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47 &&
    data[4] === 0x0d &&
    data[5] === 0x0a &&
    data[6] === 0x1a &&
    data[7] === 0x0a &&
    data.toString("ascii", 12, 16) === "IHDR"

  if (!isPng) {
    return { ok: false, error: `print_art "${artPath}" is not a valid PNG file` }
  }

  const width = data.readUInt32BE(16)
  const height = data.readUInt32BE(20)
  const colorType = data[25]

  let hasAlpha = colorType === 4 || colorType === 6
  if (!hasAlpha) {
    // Scan PNG chunks for tRNS chunk
    let offset = 8
    while (offset + 8 <= data.length) {
      const len = data.readUInt32BE(offset)
      const chunkType = data.toString("ascii", offset + 4, offset + 8)
      if (chunkType === "tRNS") {
        hasAlpha = true
        break
      }
      if (chunkType === "IEND") break
      offset += 12 + len
    }
  }

  if (!hasAlpha) {
    return {
      ok: false,
      error: `print_art "${artPath}" must be a PNG with transparency (alpha channel)`,
    }
  }

  if (width < minWidthPx || height < minHeightPx) {
    return {
      ok: false,
      error: `print_art "${artPath}" (${width}x${height}px) is smaller than required template print area (${minWidthPx}x${minHeightPx}px)`,
    }
  }

  // Same rule as the print builder: a file of another shape would be stretched on the product.
  if (minWidthPx > 1 && minHeightPx > 1) {
    const shapeError = Math.abs(width / height / (minWidthPx / minHeightPx) - 1)
    if (shapeError > 0.01) {
      return {
        ok: false,
        error: `print_art "${artPath}" (${width}x${height}px) does not have the shape of the print area (${minWidthPx}x${minHeightPx}px)`,
      }
    }
  }

  return { ok: true, width, height, hasAlpha }
}

export function validateRoutingConfigFile(dataDir) {
  const routingPath = join(dataDir, "suppliers/routing.json")
  const errors = []
  if (!existsSync(routingPath)) {
    return { ok: false, errors: [`${routingPath}: missing required routing.json`] }
  }
  let parsed
  try {
    parsed = JSON.parse(readFileSync(routingPath, "utf8"))
  } catch (err) {
    return {
      ok: false,
      errors: [`${routingPath}: invalid JSON (${err.message})`],
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, errors: [`${routingPath}: root must be a JSON object`] }
  }
  if (typeof parsed.version !== "number" || !Number.isInteger(parsed.version) || parsed.version < 1) {
    errors.push(`${routingPath}: version must be a positive integer`)
  }
  if (!Array.isArray(parsed.rules) || parsed.rules.length === 0) {
    errors.push(`${routingPath}: rules must be a non-empty array`)
  } else {
    const seenIds = new Set()
    for (let i = 0; i < parsed.rules.length; i += 1) {
      const r = parsed.rules[i]
      if (!r || typeof r !== "object" || Array.isArray(r)) {
        errors.push(`${routingPath}: rules[${i}] must be an object`)
        continue
      }
      if (typeof r.id !== "string" || !r.id.trim()) {
        errors.push(`${routingPath}: rules[${i}].id must be a non-empty string`)
      } else if (seenIds.has(r.id)) {
        errors.push(`${routingPath}: duplicate rule id "${r.id}"`)
      } else {
        seenIds.add(r.id)
      }
      if (r.sort !== undefined) {
        if (!Array.isArray(r.sort) || r.sort.length === 0) {
          errors.push(`${routingPath}: rules[${i}].sort must be a non-empty array`)
        } else {
          for (const k of r.sort) {
            if (typeof k !== "string" || !ALLOWED_ROUTING_SORT_KEYS.has(k)) {
              errors.push(`${routingPath}: rules[${i}].sort contains invalid key "${String(k)}"`)
            }
          }
        }
      }
      if (r.match !== undefined && (typeof r.match !== "object" || r.match === null || Array.isArray(r.match))) {
        errors.push(`${routingPath}: rules[${i}].match must be an object`)
      }
    }
  }
  return { ok: errors.length === 0, errors, config: parsed }
}

export function validateFontFile(fontUrl, dataDir) {
  if (typeof fontUrl !== "string" || !fontUrl.trim()) {
    return { ok: false, error: `invalid font path "${String(fontUrl)}"` }
  }
  const clean = fontUrl.trim().replace(/^\/+/, "")
  if (isAbsolute(clean)) {
    return { ok: false, error: `font path "${fontUrl}" must be inside data/fonts` }
  }
  const fontsRoot = resolve(dataDir, "fonts")
  const resolved = resolve(dataDir, clean)
  const rel = relative(fontsRoot, resolved)
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    return { ok: false, error: `font path "${fontUrl}" escapes data/fonts` }
  }
  if (!existsSync(resolved)) {
    return { ok: false, error: `missing font "${fontUrl}"` }
  }
  let st
  try {
    st = statSync(resolved)
  } catch {
    return { ok: false, error: `unreadable font "${fontUrl}"` }
  }
  if (!st.isFile() || st.size < 12) {
    return { ok: false, error: `font "${fontUrl}" is not a valid non-empty file` }
  }
  try {
    const realRoot = realpathSync(fontsRoot)
    const realFile = realpathSync(resolved)
    const realRel = relative(realRoot, realFile)
    if (!realRel || realRel.startsWith("..") || isAbsolute(realRel)) {
      return { ok: false, error: `font path "${fontUrl}" symlink escapes data/fonts` }
    }
  } catch {
    return { ok: false, error: `could not resolve real path for "${fontUrl}"` }
  }

  const buf = Buffer.alloc(4)
  let bytesRead = 0
  let fd
  try {
    fd = openSync(resolved, "r")
    bytesRead = readSync(fd, buf, 0, 4, 0)
  } catch {
    return { ok: false, error: `could not read font "${fontUrl}"` }
  } finally {
    if (fd !== undefined) closeSync(fd)
  }

  const tag = buf.toString("ascii", 0, 4)
  const isTtf =
    bytesRead >= 4 &&
    ((buf[0] === 0x00 && buf[1] === 0x01 && buf[2] === 0x00 && buf[3] === 0x00) ||
      tag === "true")
  const isOtf = bytesRead >= 4 && tag === "OTTO"
  const isWoff = bytesRead >= 4 && tag === "wOFF"
  const isWoff2 = bytesRead >= 4 && tag === "wOF2"

  if (!isTtf && !isOtf && !isWoff && !isWoff2) {
    return {
      ok: false,
      error: `font "${fontUrl}" is not a valid TTF, OTF, WOFF, or WOFF2 file`,
    }
  }

  // If the template points to a .woff2 file, also require a valid sibling .ttf for glyph measurement
  if (/\.woff2$/i.test(clean)) {
    const ttfRel = clean.replace(/\.woff2$/i, ".ttf")
    const ttfCheck = validateFontFile(ttfRel, dataDir)
    if (!ttfCheck.ok) {
      return {
        ok: false,
        error: `font "${fontUrl}" requires a valid sibling TTF (${ttfCheck.error})`,
      }
    }
  }

  return { ok: true }
}

function applyPersonaliserOverridePatch(cloned, patch) {
  if (!patch || typeof patch !== "object") {
    return cloned
  }
  if (typeof patch.title === "string") {
    cloned.title = patch.title
  }
  if (typeof patch.review === "boolean") {
    cloned.review = patch.review
  }
  if (patch.stage && typeof patch.stage === "object") {
    cloned.stage = {
      ...(cloned.stage || {}),
      ...structuredClone(patch.stage),
    }
  }
  if (Array.isArray(patch.fonts)) {
    cloned.fonts = structuredClone(patch.fonts)
  }
  const fieldOverrides =
    patch.fields && typeof patch.fields === "object" ? patch.fields : null
  const baseFields = Array.isArray(cloned.fields) ? cloned.fields : []
  const mergedFields = []
  for (const field of baseFields) {
    if (fieldOverrides && Object.prototype.hasOwnProperty.call(fieldOverrides, field.id)) {
      const fieldPatch = fieldOverrides[field.id]
      if (fieldPatch === null) {
        continue
      }
      if (fieldPatch && typeof fieldPatch === "object") {
        const nextField = {
          ...field,
          ...structuredClone(fieldPatch),
        }
        if (field.layer || fieldPatch.layer) {
          nextField.layer = {
            ...(field.layer || {}),
            ...(fieldPatch.layer ? structuredClone(fieldPatch.layer) : {}),
          }
        }
        mergedFields.push(nextField)
        continue
      }
    }
    mergedFields.push(field)
  }
  if (Array.isArray(patch.add)) {
    for (const extra of patch.add) {
      mergedFields.push(structuredClone(extra))
    }
  }
  cloned.fields = mergedFields
  return cloned
}

export function resolvePersonaliserConfig(baseConfig, overrides, templateHandle, templateVersion) {
  if (!baseConfig || typeof baseConfig !== "object") {
    return baseConfig
  }
  return sharedApplyOverrides(baseConfig, overrides, templateHandle, templateVersion)
}

function isFiniteInRange(val, min, max) {
  return typeof val === "number" && Number.isFinite(val) && val >= min && val <= max
}

export function validatePersonaliserConfig(config, dataDir, ctx) {
  const errors = []
  if (!config || typeof config !== "object") {
    errors.push(`${ctx}: personaliser_config must be an object`)
    return errors
  }

  // Run the single shared strict runtime schema (finite numbers, field id pattern,
  // known field types, safe asset paths, unknown condition refs, and cycle detection)
  const sharedCheck = sharedValidatePersonaliserConfig(config)
  if (!sharedCheck.ok) {
    for (const msg of sharedCheck.errors) {
      errors.push(`${ctx}: personaliser_config: ${msg}`)
    }
  }

  const stage = config.stage
  if (!stage || typeof stage !== "object") {
    errors.push(`${ctx}: personaliser_config.stage must be an object`)
  } else {
    if (stage.ratio !== undefined && !isFiniteInRange(stage.ratio, 0.1, 10)) {
      errors.push(`${ctx}: personaliser_config.stage.ratio must be between 0.1 and 10`)
    }
    if (stage.area !== undefined) {
      const a = stage.area
      if (
        !a ||
        typeof a !== "object" ||
        !isFiniteInRange(a.x, 0, 100) ||
        !isFiniteInRange(a.y, 0, 100) ||
        !isFiniteInRange(a.w, 1, 100) ||
        !isFiniteInRange(a.h, 1, 100) ||
        a.x + a.w > 100.001 ||
        a.y + a.h > 100.001
      ) {
        errors.push(`${ctx}: personaliser_config.stage.area coordinates are out of range (0..100)`)
      }
    }
    if (typeof stage.image === "string" && stage.image.trim() !== "") {
      const imgCheck = validateImageFile(stage.image, dataDir)
      if (!imgCheck.ok) {
        errors.push(`${ctx}: personaliser_config.stage.image: ${imgCheck.error}`)
      }
    } else if (stage.image !== undefined && typeof stage.image !== "string") {
      errors.push(`${ctx}: personaliser_config.stage.image must be a string`)
    }
    if (stage.layouts !== undefined) {
      if (!stage.layouts || typeof stage.layouts !== "object") {
        errors.push(`${ctx}: personaliser_config.stage.layouts must be an object`)
      } else {
        if (typeof stage.layouts.field !== "string" || !stage.layouts.field.trim()) {
          errors.push(`${ctx}: personaliser_config.stage.layouts.field must be a non-empty string`)
        }
        const byMap = stage.layouts.by
        if (!byMap || typeof byMap !== "object") {
          errors.push(`${ctx}: personaliser_config.stage.layouts.by must be an object`)
        } else {
          for (const [layoutKey, layoutVal] of Object.entries(byMap)) {
            if (!layoutVal || typeof layoutVal !== "object") {
              errors.push(
                `${ctx}: personaliser_config.stage.layouts.by.${layoutKey} must be an object`
              )
              continue
            }
            if (typeof layoutVal.image === "string" && layoutVal.image.trim() !== "") {
              const imgCheck = validateImageFile(layoutVal.image, dataDir)
              if (!imgCheck.ok) {
                errors.push(
                  `${ctx}: personaliser_config.stage.layouts.by.${layoutKey}.image: ${imgCheck.error}`
                )
              }
            }
            if (layoutVal.layers !== undefined) {
              if (!layoutVal.layers || typeof layoutVal.layers !== "object") {
                errors.push(
                  `${ctx}: personaliser_config.stage.layouts.by.${layoutKey}.layers must be an object`
                )
              } else {
                for (const [layerId, l] of Object.entries(layoutVal.layers)) {
                  if (!l || typeof l !== "object") continue
                  if (l.x !== undefined && !isFiniteInRange(l.x, 0, 100)) {
                    errors.push(
                      `${ctx}: personaliser_config.stage.layouts.by.${layoutKey}.layers.${layerId}.x must be between 0 and 100`
                    )
                  }
                  if (l.y !== undefined && !isFiniteInRange(l.y, 0, 100)) {
                    errors.push(
                      `${ctx}: personaliser_config.stage.layouts.by.${layoutKey}.layers.${layerId}.y must be between 0 and 100`
                    )
                  }
                  if (l.size !== undefined && !isFiniteInRange(l.size, 0.5, 100)) {
                    errors.push(
                      `${ctx}: personaliser_config.stage.layouts.by.${layoutKey}.layers.${layerId}.size must be between 0.5 and 100`
                    )
                  }
                  if (l.maxWidth !== undefined && !isFiniteInRange(l.maxWidth, 1, 100)) {
                    errors.push(
                      `${ctx}: personaliser_config.stage.layouts.by.${layoutKey}.layers.${layerId}.maxWidth must be between 1 and 100`
                    )
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  if (Array.isArray(config.fonts)) {
    for (let i = 0; i < config.fonts.length; i += 1) {
      const f = config.fonts[i]
      if (f && typeof f === "object" && typeof f.url === "string" && f.url.trim()) {
        const fontCheck = validateFontFile(f.url, dataDir)
        if (!fontCheck.ok) {
          errors.push(`${ctx}: personaliser_config.fonts[${i}].url: ${fontCheck.error}`)
        }
      }
    }
  }

  if (!Array.isArray(config.fields)) {
    errors.push(`${ctx}: personaliser_config.fields must be an array`)
    return errors
  }

  const seenFieldIds = new Set()
  for (let i = 0; i < config.fields.length; i += 1) {
    const field = config.fields[i]
    const fCtx = `${ctx}: personaliser_config.fields[${i}]`
    if (!field || typeof field !== "object") {
      errors.push(`${fCtx} must be an object`)
      continue
    }
    if (typeof field.id !== "string" || !field.id.trim()) {
      errors.push(`${fCtx}: field id must be a non-empty string`)
    } else if (seenFieldIds.has(field.id)) {
      errors.push(`${fCtx}: duplicate field id "${field.id}"`)
    } else {
      seenFieldIds.add(field.id)
    }

    if (typeof field.type !== "string" || !ALLOWED_PERSONALISER_FIELD_TYPES.has(field.type)) {
      errors.push(`${fCtx} (${field.id || "?"}): unknown field type "${String(field.type)}"`)
    }

    if (field.label !== undefined && (typeof field.label !== "string" || !field.label.trim())) {
      errors.push(`${fCtx} (${field.id || "?"}): label must be a non-empty string`)
    }

    if (field.type === "text" && field.max !== undefined) {
      if (!Number.isInteger(field.max) || field.max < 1 || field.max > 500) {
        errors.push(`${fCtx} (${field.id || "?"}): text max must be an integer between 1 and 500`)
      }
    }

    if (field.type === "count") {
      const min = field.min
      const max = field.max
      if (!Number.isInteger(min) || min < 0 || min > 100) {
        errors.push(`${fCtx} (${field.id || "?"}): count min must be an integer between 0 and 100`)
      }
      if (!Number.isInteger(max) || max < (Number.isInteger(min) ? min : 0) || max > 100) {
        errors.push(`${fCtx} (${field.id || "?"}): count max must be an integer between min and 100`)
      }
      if (
        field.default !== undefined &&
        (!Number.isInteger(field.default) ||
          (Number.isInteger(min) && field.default < min) ||
          (Number.isInteger(max) && field.default > max))
      ) {
        errors.push(`${fCtx} (${field.id || "?"}): count default must be between min and max`)
      }
    }

    if (field.type === "choice" || field.type === "list") {
      if (!Array.isArray(field.options) || field.options.length === 0) {
        errors.push(`${fCtx} (${field.id || "?"}): ${field.type} field must have non-empty options[]`)
      } else {
        for (let o = 0; o < field.options.length; o += 1) {
          const opt = field.options[o]
          if (opt && typeof opt === "object" && typeof opt.image === "string" && opt.image.trim() !== "") {
            const imgCheck = validateImageFile(opt.image, dataDir)
            if (!imgCheck.ok) {
              errors.push(`${fCtx} (${field.id || "?"}).options[${o}].image: ${imgCheck.error}`)
            }
          }
        }
      }
    }

    if (field.layer !== undefined) {
      const l = field.layer
      if (!l || typeof l !== "object") {
        errors.push(`${fCtx} (${field.id || "?"}): layer must be an object`)
      } else {
        if (l.x !== undefined && !isFiniteInRange(l.x, 0, 100)) {
          errors.push(`${fCtx} (${field.id || "?"}): layer.x must be between 0 and 100`)
        }
        if (l.y !== undefined && !isFiniteInRange(l.y, 0, 100)) {
          errors.push(`${fCtx} (${field.id || "?"}): layer.y must be between 0 and 100`)
        }
        if (l.size !== undefined && !isFiniteInRange(l.size, 0.5, 100)) {
          errors.push(`${fCtx} (${field.id || "?"}): layer.size must be between 0.5 and 100`)
        }
        if (l.maxWidth !== undefined && !isFiniteInRange(l.maxWidth, 1, 100)) {
          errors.push(`${fCtx} (${field.id || "?"}): layer.maxWidth must be between 1 and 100`)
        }
        if (l.tracking !== undefined && !isFiniteInRange(l.tracking, -5, 20)) {
          errors.push(`${fCtx} (${field.id || "?"}): layer.tracking must be between -5 and 20`)
        }
        if (l.weight !== undefined && !isFiniteInRange(l.weight, 100, 900)) {
          errors.push(`${fCtx} (${field.id || "?"}): layer.weight must be between 100 and 900`)
        }
      }
    }
  }

  return errors
}

export function selectSupplySourceFromList(
  sources,
  { templateHandle, variantKey, destinationCountry = "US" }
) {
  const dest = String(destinationCountry || "US").trim().toUpperCase()
  const eligible = sources.filter(
    (s) =>
      s.active === true &&
      s.supplier_active !== false &&
      s.template_handle === templateHandle &&
      s.variant_key === variantKey &&
      Array.isArray(s.destination_countries) &&
      s.destination_countries.includes(dest)
  )
  if (eligible.length === 0) return null
  eligible.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority
    if (a.cost_minor !== b.cost_minor) return a.cost_minor - b.cost_minor
    const supCmp = a.supplier_code.localeCompare(b.supplier_code)
    if (supCmp !== 0) return supCmp
    return a.ship_from_country.localeCompare(b.ship_from_country)
  })
  return eligible[0]
}
