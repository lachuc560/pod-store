import {
  createNullProtoMap,
  DEFAULT_TEXT_MAX_LENGTH,
  FIELD_ID_RE,
  isPlainObject,
  isSafeAssetPath,
  MAX_DATA_ANSWERS,
  MAX_DATA_BYTES,
  MAX_UPLOAD_BYTES,
  validatePersonaliserConfig,
} from "./schema.js"
import type {
  AnswerSummaryItem,
  ChoiceField,
  LayerConfig,
  ListField,
  PersonaliserConfig,
  PersonaliserData,
  PersonaliserField,
  PersonaliserOverridePatch,
  PersonaliserOverrides,
  PersonaliserValidationResult,
  PhotoDataValue,
  SerializedFieldValue,
  StageLayoutEntry,
} from "./types.js"

/**
 * Letters, numbers, punctuation and spaces in any script are kept;
 * emoji and pictographs are stripped because they cannot be printed reliably.
 */
export const UNPRINTABLE = /[^\p{L}\p{M}\p{N}\p{P}\p{Zs}+&$]/gu

export { DEFAULT_TEXT_MAX_LENGTH, MAX_UPLOAD_BYTES }

const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"])

export function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n))
}

export function sanitizeText(raw: string): { value: string; stripped: boolean } {
  const clean = raw.replace(UNPRINTABLE, "")
  return { value: clean, stripped: clean !== raw }
}

/**
 * Resolves internal asset URLs under /img/, /fonts/, /api/uploads/, or in-memory blob: URLs.
 * External URLs (http:, https:, //) and script/data schemes are rejected (return "").
 */
export function resolveAssetUrl(raw: string | undefined | null): string {
  if (typeof raw !== "string") return ""
  const s = raw.trim()
  if (!s || /[\r\n\0<>'"`\\]/.test(s) || s.includes("..")) return ""
  if (s.startsWith("blob:")) return s
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s) || s.startsWith("//")) return ""
  if (s.startsWith("/img/") || s.startsWith("/fonts/") || s.startsWith("/api/uploads/")) {
    return s
  }
  if (s.startsWith("img/") || s.startsWith("fonts/")) {
    return `/${s}`
  }
  return ""
}

export function isForbiddenPhotoId(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) return true
  if (/^(data|blob|javascript|vbscript|http|https):/i.test(trimmed)) return true
  if (trimmed.includes("..") || /[\r\n\0/\\]/.test(trimmed)) return true
  return trimmed.length > 200 || !/^[a-zA-Z0-9._-]{8,200}$/.test(trimmed)
}

function applyPatch(
  base: PersonaliserConfig,
  patch: PersonaliserOverridePatch | null | undefined
): PersonaliserConfig {
  if (!patch || typeof patch !== "object") return base
  const out: PersonaliserConfig = {
    ...base,
    fields: [...(base.fields || [])],
  }
  if (patch.title !== undefined) out.title = patch.title
  if (patch.version !== undefined) out.version = patch.version
  if (patch.review !== undefined) out.review = patch.review
  if (patch.fonts !== undefined) out.fonts = structuredClone(patch.fonts)
  if (patch.stage && typeof patch.stage === "object") {
    out.stage = {
      ...(base.stage || {}),
      ...structuredClone(patch.stage),
    }
    if (base.stage?.area || patch.stage.area) {
      out.stage.area = {
        x: 0,
        y: 0,
        w: 100,
        h: 100,
        ...(base.stage?.area || {}),
        ...(patch.stage.area || {}),
      }
    }
    if (base.stage?.variants || patch.stage.variants) {
      out.stage.variants = {
        ...(base.stage?.variants || {}),
        ...(patch.stage.variants || {}),
      }
    }
  }
  const changes =
    patch.fields && typeof patch.fields === "object"
      ? patch.fields
      : ({} as Record<string, Partial<PersonaliserField> | null>)

  out.fields = out.fields
    .filter((f) => !(Object.prototype.hasOwnProperty.call(changes, f.id) && changes[f.id] === null))
    .map((f) => {
      if (!Object.prototype.hasOwnProperty.call(changes, f.id)) {
        return structuredClone(f)
      }
      const c = changes[f.id]
      if (!c || typeof c !== "object") return structuredClone(f)
      const merged = {
        ...structuredClone(f),
        ...structuredClone(c),
        id: f.id,
        type: f.type,
      } as PersonaliserField
      if (c.layer === null) {
        delete merged.layer
      } else if (f.layer || c.layer) {
        merged.layer = {
          ...(f.layer || {}),
          ...(c.layer || {}),
        }
      }
      return merged
    })

  if (Array.isArray(patch.add)) {
    for (const extra of patch.add) {
      if (!extra || typeof extra !== "object") continue
      out.fields.push(structuredClone(extra))
    }
  }
  return out
}

export function applyOverrides(
  base: PersonaliserConfig,
  overrides: PersonaliserOverrides | null | undefined,
  templateHandle?: string,
  templateVersion?: number
): PersonaliserConfig {
  let out = structuredClone(base)
  if (templateHandle !== undefined) {
    out.templateHandle = templateHandle
  }
  if (templateVersion !== undefined) {
    out.templateVersion = templateVersion
  }
  if (!overrides || typeof overrides !== "object") return out
  out = applyPatch(out, overrides)
  if (
    templateHandle &&
    overrides.byTemplate &&
    Object.prototype.hasOwnProperty.call(overrides.byTemplate, templateHandle) &&
    overrides.byTemplate[templateHandle]
  ) {
    out = applyPatch(out, overrides.byTemplate[templateHandle])
  }
  return out
}

export function isFieldRequired(field: PersonaliserField): boolean {
  return field.required !== false && field.type !== "count"
}

export function isFieldCounted(field: PersonaliserField): boolean {
  if (!isFieldRequired(field)) return false
  if (field.type === "text" || field.type === "photo") return true
  if (field.type === "choice" || field.type === "list") {
    return field.preselect === false
  }
  return false
}

/**
 * Strictly resolves a choice/list answer to a declared option index.
 * Accepts:
 *  - exact 2-element tuple `[index, declaredValue]` where `options[index]` matches `declaredValue`
 *  - exact declared string value matching `opt.value ?? opt.label`
 * Rejects contradictory tuples, extra elements, unknown values, or bare numbers.
 */
export function resolveOptionIndex(
  field: ChoiceField | ListField,
  raw: unknown
): number | null {
  const options = Array.isArray(field.options) ? field.options : []
  if (options.length === 0) return null

  if (Array.isArray(raw)) {
    if (raw.length !== 2) return null
    const [idx, val] = raw
    if (typeof idx !== "number" || !Number.isInteger(idx) || idx < 0 || idx >= options.length) {
      return null
    }
    if (typeof val !== "string") return null
    const opt = options[idx]
    const expected = String(opt.value ?? opt.label)
    return val === expected ? idx : null
  }

  if (typeof raw === "string") {
    const byVal = options.findIndex((o) => String(o.value ?? o.label) === raw)
    return byVal >= 0 ? byVal : null
  }

  return null
}

function readValueFromMap(
  values: Map<string, unknown> | Record<string, unknown>,
  key: string
): unknown {
  if (values instanceof Map) {
    return values.get(key)
  }
  if (!Object.prototype.hasOwnProperty.call(values, key)) {
    return undefined
  }
  return values[key]
}

function readFieldFromMap(
  fieldById: Map<string, PersonaliserField> | Record<string, PersonaliserField>,
  key: string
): PersonaliserField | undefined {
  if (fieldById instanceof Map) {
    return fieldById.get(key)
  }
  if (!Object.prototype.hasOwnProperty.call(fieldById, key)) {
    return undefined
  }
  return fieldById[key]
}

function getComparableConditionValue(
  srcField: PersonaliserField,
  val: unknown
): string | number | undefined {
  if (val === undefined || val === null) return undefined
  if (srcField.type === "choice" || srcField.type === "list") {
    // Support both serialized [idx, value] / value and element's internal numeric index
    if (typeof val === "number" && Number.isInteger(val) && srcField.options[val]) {
      const opt = srcField.options[val]
      return String(opt.value ?? opt.label)
    }
    const idx = resolveOptionIndex(srcField, val)
    if (idx === null) return undefined
    const opt = srcField.options[idx]
    return String(opt.value ?? opt.label)
  }
  if (srcField.type === "count") {
    if (typeof val === "number" && Number.isInteger(val)) return val
    return undefined
  }
  if (srcField.type === "text") {
    return typeof val === "string" ? val.trim() : undefined
  }
  return undefined
}

export function isFieldVisible(
  field: PersonaliserField,
  values: Map<string, unknown> | Record<string, unknown>,
  fieldById: Map<string, PersonaliserField> | Record<string, PersonaliserField>
): boolean {
  const w = field.when
  if (!w) return true
  const src = readFieldFromMap(fieldById, w.field)
  // Fail closed if referencing an undeclared field
  if (!src) return false

  const raw = readValueFromMap(values, w.field)
  const comparable = getComparableConditionValue(src, raw)
  if (comparable === undefined) return false

  if (w.min != null) {
    if (typeof comparable !== "number" || !Number.isFinite(comparable) || comparable < w.min) {
      return false
    }
  }
  if (w.max != null) {
    if (typeof comparable !== "number" || !Number.isFinite(comparable) || comparable > w.max) {
      return false
    }
  }
  if (w.equals != null) {
    if (comparable !== w.equals) return false
  }
  return true
}

export function getFieldDependencyOrder(fields: PersonaliserField[]): string[] {
  const fieldMap = new Map<string, PersonaliserField>()
  for (const f of fields) fieldMap.set(f.id, f)
  const state = new Map<string, 0 | 1 | 2>()
  const order: string[] = []

  const visit = (id: string): void => {
    const s = state.get(id) ?? 0
    if (s === 2 || s === 1) return
    state.set(id, 1)
    const f = fieldMap.get(id)
    const dep = f?.when?.field
    if (dep && dep !== id && fieldMap.has(dep)) {
      visit(dep)
    }
    state.set(id, 2)
    order.push(id)
  }

  for (const f of fields) visit(f.id)
  return order
}

export function resolveVisibleFields(
  config: PersonaliserConfig,
  values: Map<string, unknown> | Record<string, unknown>
): PersonaliserField[] {
  const fields = Array.isArray(config.fields) ? config.fields : []
  const byId = new Map<string, PersonaliserField>()
  for (const f of fields) byId.set(f.id, f)
  const order = getFieldDependencyOrder(fields)
  const visibleMap = new Map<string, unknown>()
  const visibleIds = new Set<string>()

  for (const id of order) {
    const f = byId.get(id)
    if (!f) continue
    if (!isFieldVisible(f, visibleMap, byId)) continue
    visibleIds.add(id)
    const v = readValueFromMap(values, id)
    if (v !== undefined) {
      visibleMap.set(id, v)
    }
  }
  return fields.filter((f) => visibleIds.has(f.id))
}

export function resolveStageLayout(
  config: PersonaliserConfig,
  values: Map<string, unknown> | Record<string, unknown>
): StageLayoutEntry | null {
  const set = config.stage?.layouts
  if (!set || !set.field || !set.by) return null
  const field = (config.fields || []).find((f) => f.id === set.field)
  if (!field) return null
  const raw = readValueFromMap(values, set.field)
  const key = getComparableConditionValue(field, raw)
  if (key === undefined || key === null) return null
  const keyStr = String(key)
  if (FORBIDDEN_KEYS.has(keyStr) || !Object.prototype.hasOwnProperty.call(set.by, keyStr)) {
    return null
  }
  return set.by[keyStr] || null
}

function normalizeVariantKey(options: Record<string, string>): string {
  return Object.entries(options)
    .map(([k, v]) => `${k.trim().toLowerCase()}=${v.trim().toLowerCase()}`)
    .sort()
    .join("|")
}

/**
 * Resolves the active stage base image in priority order:
 *  1. Active stage layout image (e.g. per-count layout)
 *  2. Per-variant stage image in `stage.variants` (matches normalized variant key or option value)
 *  3. `stage.image`
 *  4. Product fallback image
 */
export function resolveStageBaseImage(
  config: PersonaliserConfig,
  values: Map<string, unknown> | Record<string, unknown>,
  variantOptions?: Record<string, string> | null,
  fallbackImage?: string | null
): string {
  const layout = resolveStageLayout(config, values)
  if (layout?.image && isSafeAssetPath(layout.image)) {
    return resolveAssetUrl(layout.image)
  }

  const variantsMap = config.stage?.variants
  if (variantsMap && variantOptions && typeof variantOptions === "object") {
    const normKey = normalizeVariantKey(variantOptions)
    const entries = Object.entries(variantsMap)
    for (const [k, img] of entries) {
      if (k.trim().toLowerCase() === normKey && isSafeAssetPath(img)) {
        return resolveAssetUrl(img)
      }
    }
    const optValues = Object.values(variantOptions).map((v) => v.trim().toLowerCase())
    for (const [k, img] of entries) {
      if (optValues.includes(k.trim().toLowerCase()) && isSafeAssetPath(img)) {
        return resolveAssetUrl(img)
      }
    }
  }

  if (config.stage?.image && isSafeAssetPath(config.stage.image)) {
    return resolveAssetUrl(config.stage.image)
  }

  return resolveAssetUrl(fallbackImage || "")
}

export function resolveEffectiveLayer(
  field: PersonaliserField,
  layout: StageLayoutEntry | null
): LayerConfig | undefined {
  if (!field.layer) return undefined
  if (!layout?.layers || !Object.prototype.hasOwnProperty.call(layout.layers, field.id)) {
    return field.layer
  }
  const patch = layout.layers[field.id]
  if (!patch) return field.layer
  return { ...field.layer, ...patch }
}

export function isConfigPersonalised(
  config: PersonaliserConfig | null | undefined
): boolean {
  return Boolean(config && Array.isArray(config.fields) && config.fields.length > 0)
}

export function byteLengthUtf8(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length
}

/**
 * Validates personaliser answers against a resolved config in strict topological dependency order.
 * Conditions are evaluated ONLY against validated values of visible declared fields.
 */
export function validatePersonaliserData(
  config: PersonaliserConfig,
  inputData: unknown
): PersonaliserValidationResult {
  const errors = createNullProtoMap<string>()
  const missing: string[] = []
  const normalizedData = createNullProtoMap<SerializedFieldValue>() as PersonaliserData

  if (!isConfigPersonalised(config)) {
    return { valid: true, errors, missing, normalizedData }
  }

  const cfgCheck = validatePersonaliserConfig(config)
  if (!cfgCheck.ok) {
    errors._root = `Invalid personalizer configuration: ${cfgCheck.errors[0]}`
    return { valid: false, errors, missing, normalizedData }
  }

  if (!isPlainObject(inputData)) {
    const firstReq = config.fields.find((f) => isFieldRequired(f) && !f.when)
    if (firstReq) {
      errors[firstReq.id] = `Add ${firstReq.label.toLowerCase()} to continue.`
      missing.push(firstReq.id)
    } else {
      errors._root = "Personalization data is required."
    }
    return { valid: false, errors, missing, normalizedData }
  }

  const ownKeys = Object.keys(inputData)
  if (ownKeys.length > MAX_DATA_ANSWERS) {
    errors._root = `Too many personalization answers (maximum ${MAX_DATA_ANSWERS}).`
    return { valid: false, errors, missing, normalizedData }
  }
  if (byteLengthUtf8(inputData) > MAX_DATA_BYTES) {
    errors._root = "Personalization data exceeds the 8 KB size limit."
    return { valid: false, errors, missing, normalizedData }
  }

  const byId = new Map<string, PersonaliserField>()
  for (const f of config.fields) byId.set(f.id, f)

  // Validated values of visible fields ONLY (prevents hidden-controller spoofing)
  const validatedMap = new Map<string, SerializedFieldValue>()

  for (const fieldId of cfgCheck.order) {
    const f = byId.get(fieldId)
    if (!f) continue

    if (!isFieldVisible(f, validatedMap, byId)) {
      continue
    }

    const req = isFieldRequired(f)
    const hasOwn = Object.prototype.hasOwnProperty.call(inputData, f.id)
    const raw = hasOwn ? inputData[f.id] : undefined

    if (f.type === "text") {
      const maxLen = f.max ?? DEFAULT_TEXT_MAX_LENGTH
      if (raw === undefined || raw === null || raw === "") {
        if (req) {
          errors[f.id] = `Add ${f.label.toLowerCase()} to continue.`
          missing.push(f.id)
        }
        continue
      }
      if (typeof raw !== "string") {
        errors[f.id] = `${f.label} must be text.`
        continue
      }
      const { value: cleaned } = sanitizeText(raw)
      const trimmed = cleaned.trim()
      if (!trimmed) {
        if (req) {
          errors[f.id] = `Add ${f.label.toLowerCase()} to continue.`
          missing.push(f.id)
        }
        continue
      }
      if (trimmed.length > maxLen) {
        errors[f.id] = `${f.label} must be ${maxLen} characters or fewer.`
        continue
      }
      normalizedData[f.id] = trimmed
      validatedMap.set(f.id, trimmed)
      continue
    }

    if (f.type === "count") {
      const lo = f.min ?? 1
      const hi = f.max ?? 10
      const def = clamp(f.default ?? lo, lo, hi)
      if (raw === undefined) {
        normalizedData[f.id] = def
        validatedMap.set(f.id, def)
        continue
      }
      if (typeof raw !== "number" || !Number.isInteger(raw) || raw < lo || raw > hi) {
        errors[f.id] = `${f.label} must be a whole number between ${lo} and ${hi}.`
        continue
      }
      normalizedData[f.id] = raw
      validatedMap.set(f.id, raw)
      continue
    }

    if (f.type === "choice" || f.type === "list") {
      if (raw === undefined || raw === null || raw === "") {
        if (req) {
          errors[f.id] = `Choose ${f.label.toLowerCase()} to continue.`
          missing.push(f.id)
        }
        continue
      }
      const idx = resolveOptionIndex(f, raw)
      if (idx === null) {
        errors[f.id] = `Choose a valid option for ${f.label.toLowerCase()}.`
        continue
      }
      const opt = f.options[idx]
      const canon: [number, string] = [idx, String(opt.value ?? opt.label)]
      normalizedData[f.id] = canon
      validatedMap.set(f.id, canon)
      continue
    }

    if (f.type === "photo") {
      if (raw === undefined || raw === null || raw === "") {
        if (req) {
          errors[f.id] = `Upload ${f.label.toLowerCase()} to continue.`
          missing.push(f.id)
        }
        continue
      }
      if (raw === "later") {
        if (f.later) {
          normalizedData[f.id] = "later"
          validatedMap.set(f.id, "later")
        } else {
          errors[f.id] = `Upload ${f.label.toLowerCase()} before adding to cart.`
        }
        continue
      }
      if (!isPlainObject(raw)) {
        errors[f.id] = `Invalid photo reference for ${f.label.toLowerCase()}.`
        continue
      }
      const id = typeof raw.id === "string" ? raw.id.trim() : ""
      if (!id || isForbiddenPhotoId(id)) {
        errors[f.id] = `Photo for ${f.label.toLowerCase()} must be uploaded before checkout.`
        continue
      }
      if (
        raw.zoom !== undefined &&
        (typeof raw.zoom !== "number" || !Number.isFinite(raw.zoom) || raw.zoom < 1 || raw.zoom > 3)
      ) {
        errors[f.id] = `Invalid photo zoom for ${f.label.toLowerCase()}.`
        continue
      }
      if (
        raw.x !== undefined &&
        (typeof raw.x !== "number" || !Number.isFinite(raw.x) || raw.x < -1 || raw.x > 1)
      ) {
        errors[f.id] = `Invalid photo position for ${f.label.toLowerCase()}.`
        continue
      }
      if (
        raw.y !== undefined &&
        (typeof raw.y !== "number" || !Number.isFinite(raw.y) || raw.y < -1 || raw.y > 1)
      ) {
        errors[f.id] = `Invalid photo position for ${f.label.toLowerCase()}.`
        continue
      }
      if (raw.cut !== undefined && typeof raw.cut !== "boolean") {
        errors[f.id] = `Invalid photo cutout flag for ${f.label.toLowerCase()}.`
        continue
      }
      if (raw.cut === true && !f.cutout) {
        errors[f.id] = `Background removal is not enabled for ${f.label.toLowerCase()}.`
        continue
      }
      const normalizedPhoto: PhotoDataValue = {
        id,
        zoom: raw.zoom !== undefined ? Number(raw.zoom.toFixed(3)) : 1,
        x: raw.x !== undefined ? Number(raw.x.toFixed(3)) : 0,
        y: raw.y !== undefined ? Number(raw.y.toFixed(3)) : 0,
        cut: Boolean(raw.cut),
      }
      normalizedData[f.id] = normalizedPhoto
      validatedMap.set(f.id, normalizedPhoto)
    }
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    missing,
    normalizedData,
  }
}

/**
 * Checks whether client-supplied `_data` matches `normalizedData` after trimming strings.
 * Rejects extra/unknown/hidden keys, stripped characters (e.g. emoji), non-canonical choice
 * representations, or unexpected properties on photo objects.
 */
export function checkCanonicalPersonaliserData(
  rawInput: Record<string, unknown>,
  normalizedData: PersonaliserData
): { ok: true } | { ok: false; reason: string } {
  const rawKeys = Object.keys(rawInput)
  const normKeys = Object.keys(normalizedData)

  for (const k of rawKeys) {
    if (!FIELD_ID_RE.test(k) || FORBIDDEN_KEYS.has(k)) {
      return { ok: false, reason: `Unexpected personalization field "${k}".` }
    }
    if (!Object.prototype.hasOwnProperty.call(normalizedData, k)) {
      return {
        ok: false,
        reason: `Personalization field "${k}" is not allowed or not active for the current selections.`,
      }
    }
  }

  for (const k of normKeys) {
    if (!Object.prototype.hasOwnProperty.call(rawInput, k)) {
      return {
        ok: false,
        reason: `Personalization field "${k}" must be sent explicitly in canonical form.`,
      }
    }
    const rawVal = rawInput[k]
    const normVal = normalizedData[k]

    if (typeof normVal === "string") {
      if (typeof rawVal !== "string" || rawVal.trim() !== normVal) {
        return {
          ok: false,
          reason: `Personalization value for "${k}" contains unsupported characters or differs from its canonical form.`,
        }
      }
    } else if (typeof normVal === "number") {
      if (typeof rawVal !== "number" || rawVal !== normVal) {
        return {
          ok: false,
          reason: `Personalization value for "${k}" must be a canonical integer.`,
        }
      }
    } else if (Array.isArray(normVal)) {
      if (
        !Array.isArray(rawVal) ||
        rawVal.length !== 2 ||
        rawVal[0] !== normVal[0] ||
        rawVal[1] !== normVal[1]
      ) {
        return {
          ok: false,
          reason: `Personalization choice for "${k}" does not match its canonical format.`,
        }
      }
    } else if (isPlainObject(normVal)) {
      if (!isPlainObject(rawVal)) {
        return { ok: false, reason: `Personalization photo for "${k}" is invalid.` }
      }
      const allowedPhotoKeys = new Set(["id", "zoom", "x", "y", "cut"])
      for (const pk of Object.keys(rawVal)) {
        if (!allowedPhotoKeys.has(pk)) {
          return {
            ok: false,
            reason: `Personalization photo "${k}" contains unexpected property "${pk}".`,
          }
        }
      }
      const normPhoto = normVal as PhotoDataValue
      const rawId = typeof rawVal.id === "string" ? rawVal.id.trim() : ""
      const rawZoom = rawVal.zoom === undefined ? 1 : rawVal.zoom
      const rawX = rawVal.x === undefined ? 0 : rawVal.x
      const rawY = rawVal.y === undefined ? 0 : rawVal.y
      const rawCut = rawVal.cut === undefined ? false : rawVal.cut
      if (
        rawId !== normPhoto.id ||
        rawZoom !== normPhoto.zoom ||
        rawX !== normPhoto.x ||
        rawY !== normPhoto.y ||
        rawCut !== normPhoto.cut
      ) {
        return {
          ok: false,
          reason: `Personalization photo "${k}" differs from its canonical form.`,
        }
      }
    }
  }

  return { ok: true }
}

export function formatAnswersSummary(
  config: PersonaliserConfig,
  data: PersonaliserData | null | undefined
): AnswerSummaryItem[] {
  if (!config || !Array.isArray(config.fields) || !data) return []
  const visible = resolveVisibleFields(config, data)

  const items: AnswerSummaryItem[] = []
  for (const f of visible) {
    if (!Object.prototype.hasOwnProperty.call(data, f.id)) continue
    const raw = data[f.id]
    if (raw === undefined || raw === null || raw === "") continue

    if (f.type === "text") {
      const str = String(raw).trim()
      if (str) items.push({ fieldId: f.id, label: f.label, value: str })
    } else if (f.type === "count") {
      items.push({ fieldId: f.id, label: f.label, value: String(raw) })
    } else if (f.type === "choice" || f.type === "list") {
      const idx = resolveOptionIndex(f, raw)
      if (idx !== null && f.options[idx]) {
        items.push({ fieldId: f.id, label: f.label, value: f.options[idx].label })
      }
    } else if (f.type === "photo") {
      if (raw === "later") {
        items.push({ fieldId: f.id, label: f.label, value: "Send photo after checkout" })
      } else if (typeof raw === "object" && !Array.isArray(raw) && raw.id) {
        items.push({
          fieldId: f.id,
          label: f.label,
          value: raw.cut ? "Photo uploaded (background removed)" : "Photo uploaded",
        })
      }
    }
  }
  return items
}
