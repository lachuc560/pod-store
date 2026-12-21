import type {
  ChoiceField,
  CountField,
  FieldOption,
  FontConfig,
  LayerConfig,
  ListField,
  PersonaliserConfig,
  PersonaliserField,
  PhotoField,
  StageConfig,
  TextField,
  WhenCondition,
} from "./types.js"

/**
 * Shared limits and defaults used identically by catalog validator, backend, and browser.
 */
export const DEFAULT_TEXT_MAX_LENGTH = 20
export const MAX_TEXT_FIELD_LIMIT = 500
export const MAX_DATA_BYTES = 8 * 1024
export const MAX_DATA_ANSWERS = 40
export const MAX_LINE_METADATA_BYTES = 12 * 1024
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024
export const MAX_UPLOAD_PIXELS = 60_000_000
export const MAX_CART_BATCH_LINES = 12
export const MAX_LINE_QUANTITY = 50

export const FIELD_ID_RE = /^[a-z][a-z0-9_]{0,31}$/
const KNOWN_FIELD_TYPES = new Set(["text", "choice", "list", "count", "photo"])
const KNOWN_ALIGN = new Set(["start", "middle", "end"])
const KNOWN_SHAPES = new Set(["rect", "rounded", "circle", "oval", "heart", "arch"])
const KNOWN_CHOICE_DISPLAYS = new Set(["pill", "swatch", "image"])
const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"])

const SAFE_COLOR_RE =
  /^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,24}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(\s*,\s*(0|1|0?\.\d+))?\s*\)|var\(--[a-z0-9-]+\))$/

const SAFE_FONT_KEY_RE = /^[a-z][a-z0-9_-]{0,31}$/i
const SAFE_FONT_FAMILY_RE = /^[a-zA-Z0-9\s\-_,.]{1,80}$/

export interface ConfigValidationSuccess {
  ok: true
  config: PersonaliserConfig
  order: string[]
}

export interface ConfigValidationFailure {
  ok: false
  errors: string[]
}

export type ConfigValidationResult = ConfigValidationSuccess | ConfigValidationFailure

export function createNullProtoMap<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === "object" && !Array.isArray(v))
}

export function isFiniteInRange(v: unknown, min: number, max: number): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max
}

export function isFiniteIntInRange(v: unknown, min: number, max: number): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max
}

export function isSafeColor(raw: unknown): raw is string {
  return typeof raw === "string" && SAFE_COLOR_RE.test(raw.trim())
}

/**
 * Strict asset path check for personaliser configs (no external URLs, no protocol schemes,
 * no traversal, restricted to image or font roots).
 */
export function isSafeAssetPath(
  raw: unknown,
  allowedRoots: readonly string[] = ["img/", "/img/", "static/", "/static/"]
): raw is string {
  if (typeof raw !== "string") return false
  const s = raw.trim()
  if (!s || s.length > 300) return false
  if (/[\r\n\0<>'"`\\]/.test(s)) return false
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s) || s.startsWith("//")) return false
  if (s.includes("..")) return false
  return allowedRoots.some((root) => s.startsWith(root) && s.length > root.length)
}

export function isSafeFontPath(raw: unknown): raw is string {
  return isSafeAssetPath(raw, ["fonts/", "/fonts/"])
}

function validateLayer(
  layer: unknown,
  prefix: string,
  errors: string[],
  refChecks: Array<{ source: string; targetField: string; requireChoiceOrList: boolean }>
): void {
  if (!isPlainObject(layer)) {
    errors.push(`${prefix}: layer must be an object`)
    return
  }
  const l = layer as Record<string, unknown>
  if (l.x !== undefined && !isFiniteInRange(l.x, -100, 200)) {
    errors.push(`${prefix}.x: must be a finite number between -100 and 200`)
  }
  if (l.y !== undefined && !isFiniteInRange(l.y, -100, 200)) {
    errors.push(`${prefix}.y: must be a finite number between -100 and 200`)
  }
  if (l.w !== undefined && !isFiniteInRange(l.w, 0.1, 200)) {
    errors.push(`${prefix}.w: must be a finite number between 0.1 and 200`)
  }
  if (l.h !== undefined && !isFiniteInRange(l.h, 0.1, 200)) {
    errors.push(`${prefix}.h: must be a finite number between 0.1 and 200`)
  }
  if (l.size !== undefined && !isFiniteInRange(l.size, 0.5, 100)) {
    errors.push(`${prefix}.size: must be a finite number between 0.5 and 100`)
  }
  if (l.minSize !== undefined && !isFiniteInRange(l.minSize, 0.5, 100)) {
    errors.push(`${prefix}.minSize: must be a finite number between 0.5 and 100`)
  }
  if (l.maxWidth !== undefined && !isFiniteInRange(l.maxWidth, 1, 200)) {
    errors.push(`${prefix}.maxWidth: must be a finite number between 1 and 200`)
  }
  if (l.tracking !== undefined && !isFiniteInRange(l.tracking, -1, 5)) {
    errors.push(`${prefix}.tracking: must be a finite number between -1 and 5`)
  }
  if (l.rotate !== undefined && !isFiniteInRange(l.rotate, -360, 360)) {
    errors.push(`${prefix}.rotate: must be a finite number between -360 and 360`)
  }
  if (l.align !== undefined && (typeof l.align !== "string" || !KNOWN_ALIGN.has(l.align))) {
    errors.push(`${prefix}.align: must be one of start, middle, end`)
  }
  if (l.shape !== undefined && (typeof l.shape !== "string" || !KNOWN_SHAPES.has(l.shape))) {
    errors.push(`${prefix}.shape: unsupported shape`)
  }
  if (l.color !== undefined && !isSafeColor(l.color)) {
    errors.push(`${prefix}.color: invalid color value`)
  }
  if (l.font !== undefined && (typeof l.font !== "string" || !SAFE_FONT_KEY_RE.test(l.font))) {
    errors.push(`${prefix}.font: invalid font key`)
  }
  if (l.fontFrom !== undefined) {
    if (typeof l.fontFrom !== "string" || !FIELD_ID_RE.test(l.fontFrom)) {
      errors.push(`${prefix}.fontFrom: invalid field reference`)
    } else {
      refChecks.push({ source: `${prefix}.fontFrom`, targetField: l.fontFrom, requireChoiceOrList: true })
    }
  }
  if (l.colorFrom !== undefined) {
    if (typeof l.colorFrom !== "string" || !FIELD_ID_RE.test(l.colorFrom)) {
      errors.push(`${prefix}.colorFrom: invalid field reference`)
    } else {
      refChecks.push({ source: `${prefix}.colorFrom`, targetField: l.colorFrom, requireChoiceOrList: true })
    }
  }
  if (l.weight !== undefined) {
    const validNum = typeof l.weight === "number" && isFiniteIntInRange(l.weight, 100, 900)
    const validStr = typeof l.weight === "string" && /^(normal|bold|[1-9]00)$/.test(l.weight)
    if (!validNum && !validStr) {
      errors.push(`${prefix}.weight: invalid font weight`)
    }
  }
  if (l.upper !== undefined && typeof l.upper !== "boolean") {
    errors.push(`${prefix}.upper: must be boolean`)
  }
}

function validateOptions(options: unknown, prefix: string, errors: string[]): void {
  if (!Array.isArray(options) || options.length === 0) {
    errors.push(`${prefix}.options: must be a non-empty array`)
    return
  }
  const seenValues = new Set<string>()
  for (let i = 0; i < options.length; i += 1) {
    const opt = options[i] as FieldOption | unknown
    if (!isPlainObject(opt) || typeof opt.label !== "string" || !opt.label.trim()) {
      errors.push(`${prefix}.options[${i}]: label must be a non-empty string`)
      continue
    }
    if (opt.value !== undefined && typeof opt.value !== "string") {
      errors.push(`${prefix}.options[${i}].value: must be a string`)
    }
    const effective = String(opt.value ?? opt.label).trim()
    if (!effective) {
      errors.push(`${prefix}.options[${i}]: option value cannot be empty`)
    } else if (seenValues.has(effective)) {
      errors.push(`${prefix}.options[${i}]: duplicate option value "${effective}"`)
    } else {
      seenValues.add(effective)
    }
    if (opt.image !== undefined && opt.image !== "" && !isSafeAssetPath(opt.image)) {
      errors.push(`${prefix}.options[${i}].image: must be an image asset path under img/`)
    }
    if (opt.thumb !== undefined && opt.thumb !== "" && !isSafeAssetPath(opt.thumb)) {
      errors.push(`${prefix}.options[${i}].thumb: must be an image asset path under img/`)
    }
  }
}

export function validatePersonaliserConfig(raw: unknown): ConfigValidationResult {
  const errors: string[] = []
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ["personaliser_config must be an object"] }
  }

  const cfg = raw as Record<string, unknown>

  if (cfg.title !== undefined && typeof cfg.title !== "string") {
    errors.push("title must be a string")
  }
  if (cfg.version !== undefined && !isFiniteIntInRange(cfg.version, 1, 10000)) {
    errors.push("version must be a positive integer")
  }
  if (cfg.templateHandle !== undefined && (typeof cfg.templateHandle !== "string" || !cfg.templateHandle.trim())) {
    errors.push("templateHandle must be a non-empty string")
  }
  if (cfg.templateVersion !== undefined && !isFiniteIntInRange(cfg.templateVersion, 1, 10000)) {
    errors.push("templateVersion must be a positive integer")
  }
  if (cfg.review !== undefined && typeof cfg.review !== "boolean") {
    errors.push("review must be a boolean")
  }

  const refChecks: Array<{ source: string; targetField: string; requireChoiceOrList: boolean }> = []

  // Fonts
  if (cfg.fonts !== undefined) {
    if (!Array.isArray(cfg.fonts)) {
      errors.push("fonts must be an array")
    } else {
      for (let i = 0; i < cfg.fonts.length; i += 1) {
        const fn = cfg.fonts[i] as FontConfig | unknown
        if (!isPlainObject(fn)) {
          errors.push(`fonts[${i}] must be an object`)
          continue
        }
        if (typeof fn.key !== "string" || !SAFE_FONT_KEY_RE.test(fn.key)) {
          errors.push(`fonts[${i}].key must be a valid font key`)
        }
        if (typeof fn.family !== "string" || !SAFE_FONT_FAMILY_RE.test(fn.family)) {
          errors.push(`fonts[${i}].family must be a safe font family name`)
        }
        if (fn.url !== undefined && fn.url !== "" && !isSafeFontPath(fn.url)) {
          errors.push(`fonts[${i}].url must be under /fonts/ (no external URLs)`)
        }
      }
    }
  }

  // Stage
  if (cfg.stage !== undefined) {
    if (!isPlainObject(cfg.stage)) {
      errors.push("stage must be an object")
    } else {
      const stage = cfg.stage as StageConfig & Record<string, unknown>
      if (stage.image !== undefined && stage.image !== "" && !isSafeAssetPath(stage.image)) {
        errors.push("stage.image must be an asset path under img/")
      }
      if (stage.ratio !== undefined && !isFiniteInRange(stage.ratio, 0.2, 5)) {
        errors.push("stage.ratio must be a finite number between 0.2 and 5")
      }
      if (stage.area !== undefined) {
        if (!isPlainObject(stage.area)) {
          errors.push("stage.area must be an object")
        } else {
          const a = stage.area as Record<string, unknown>
          if (!isFiniteInRange(a.x, 0, 100) || !isFiniteInRange(a.y, 0, 100)) {
            errors.push("stage.area.x and y must be between 0 and 100")
          }
          if (!isFiniteInRange(a.w, 1, 100) || !isFiniteInRange(a.h, 1, 100)) {
            errors.push("stage.area.w and h must be between 1 and 100")
          }
          if (
            typeof a.x === "number" &&
            typeof a.w === "number" &&
            a.x + a.w > 100.01
          ) {
            errors.push("stage.area.x + w must not exceed 100")
          }
          if (
            typeof a.y === "number" &&
            typeof a.h === "number" &&
            a.y + a.h > 100.01
          ) {
            errors.push("stage.area.y + h must not exceed 100")
          }
        }
      }
      if (stage.print_box !== undefined) {
        const b = stage.print_box as unknown
        if (
          !isPlainObject(b) ||
          !isFiniteInRange(b.x, -300, 100) ||
          !isFiniteInRange(b.y, -300, 100) ||
          !isFiniteInRange(b.w, 1, 400) ||
          !isFiniteInRange(b.h, 1, 400)
        ) {
          errors.push("stage.print_box needs finite x, y (-300..100) and w, h (1..400)")
        }
      }
      if (stage.variants !== undefined) {
        if (!isPlainObject(stage.variants)) {
          errors.push("stage.variants must be an object")
        } else {
          for (const [k, img] of Object.entries(stage.variants)) {
            if (FORBIDDEN_KEYS.has(k) || !k.trim()) {
              errors.push(`stage.variants key "${k}" is invalid`)
              continue
            }
            if (!isSafeAssetPath(img)) {
              errors.push(`stage.variants.${k} must be an image asset path under img/`)
            }
          }
        }
      }
      if (stage.layouts !== undefined) {
        if (!isPlainObject(stage.layouts)) {
          errors.push("stage.layouts must be an object")
        } else {
          const layouts = stage.layouts as Record<string, unknown>
          if (typeof layouts.field !== "string" || !FIELD_ID_RE.test(layouts.field)) {
            errors.push("stage.layouts.field must be a valid field id")
          } else {
            refChecks.push({
              source: "stage.layouts.field",
              targetField: layouts.field,
              requireChoiceOrList: false,
            })
          }
          if (!isPlainObject(layouts.by)) {
            errors.push("stage.layouts.by must be an object")
          } else {
            for (const [key, entry] of Object.entries(layouts.by)) {
              if (FORBIDDEN_KEYS.has(key)) {
                errors.push(`stage.layouts.by key "${key}" is forbidden`)
                continue
              }
              if (!isPlainObject(entry)) {
                errors.push(`stage.layouts.by.${key} must be an object`)
                continue
              }
              if (entry.image !== undefined && entry.image !== "" && !isSafeAssetPath(entry.image)) {
                errors.push(`stage.layouts.by.${key}.image must be under img/`)
              }
              if (entry.layers !== undefined) {
                if (!isPlainObject(entry.layers)) {
                  errors.push(`stage.layouts.by.${key}.layers must be an object`)
                } else {
                  for (const [fid, patch] of Object.entries(entry.layers)) {
                    if (FORBIDDEN_KEYS.has(fid) || !FIELD_ID_RE.test(fid)) {
                      errors.push(`stage.layouts.by.${key}.layers.${fid}: invalid field id`)
                      continue
                    }
                    refChecks.push({
                      source: `stage.layouts.by.${key}.layers.${fid}`,
                      targetField: fid,
                      requireChoiceOrList: false,
                    })
                    validateLayer(patch, `stage.layouts.by.${key}.layers.${fid}`, errors, refChecks)
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  // Fields
  if (!Array.isArray(cfg.fields)) {
    errors.push("fields must be an array")
    return { ok: false, errors }
  }
  if (cfg.fields.length > MAX_DATA_ANSWERS) {
    errors.push(`fields count exceeds maximum of ${MAX_DATA_ANSWERS}`)
  }

  const fieldMap = new Map<string, PersonaliserField>()

  for (let i = 0; i < cfg.fields.length; i += 1) {
    const rawField = cfg.fields[i]
    const prefix = `fields[${i}]`
    if (!isPlainObject(rawField)) {
      errors.push(`${prefix} must be an object`)
      continue
    }
    const id = rawField.id
    if (typeof id !== "string" || !FIELD_ID_RE.test(id) || FORBIDDEN_KEYS.has(id)) {
      errors.push(`${prefix}.id must match /^[a-z][a-z0-9_]{0,31}$/`)
      continue
    }
    if (fieldMap.has(id)) {
      errors.push(`${prefix}: duplicate field id "${id}"`)
      continue
    }
    const type = rawField.type
    if (typeof type !== "string" || !KNOWN_FIELD_TYPES.has(type)) {
      errors.push(`${prefix}.type "${String(type)}" is not a supported field type`)
      continue
    }
    if (typeof rawField.label !== "string" || !rawField.label.trim()) {
      errors.push(`${prefix}.label must be a non-empty string`)
    }
    if (rawField.required !== undefined && typeof rawField.required !== "boolean") {
      errors.push(`${prefix}.required must be a boolean`)
    }
    if (rawField.layer !== undefined) {
      validateLayer(rawField.layer, `${prefix}.layer`, errors, refChecks)
    }

    if (rawField.when !== undefined) {
      if (!isPlainObject(rawField.when)) {
        errors.push(`${prefix}.when must be an object`)
      } else {
        const w = rawField.when as WhenCondition & Record<string, unknown>
        if (typeof w.field !== "string" || !FIELD_ID_RE.test(w.field)) {
          errors.push(`${prefix}.when.field must be a valid field id`)
        }
        if (w.min !== undefined && !isFiniteInRange(w.min, -10000, 10000)) {
          errors.push(`${prefix}.when.min must be a finite number`)
        }
        if (w.max !== undefined && !isFiniteInRange(w.max, -10000, 10000)) {
          errors.push(`${prefix}.when.max must be a finite number`)
        }
        if (
          typeof w.min === "number" &&
          typeof w.max === "number" &&
          w.min > w.max
        ) {
          errors.push(`${prefix}.when.min cannot exceed when.max`)
        }
        if (
          w.equals !== undefined &&
          typeof w.equals !== "string" &&
          !(typeof w.equals === "number" && Number.isFinite(w.equals))
        ) {
          errors.push(`${prefix}.when.equals must be a string or finite number`)
        }
      }
    }

    if (type === "text") {
      const tf = rawField as unknown as TextField
      if (tf.max !== undefined && !isFiniteIntInRange(tf.max, 1, MAX_TEXT_FIELD_LIMIT)) {
        errors.push(`${prefix}.max must be an integer between 1 and ${MAX_TEXT_FIELD_LIMIT}`)
      }
      if (tf.default !== undefined && typeof tf.default !== "string") {
        errors.push(`${prefix}.default must be a string`)
      }
    } else if (type === "count") {
      const nf = rawField as unknown as CountField
      const lo = nf.min ?? 1
      const hi = nf.max ?? 10
      if (!isFiniteIntInRange(lo, 0, 100)) {
        errors.push(`${prefix}.min must be an integer between 0 and 100`)
      }
      if (!isFiniteIntInRange(hi, 1, 100)) {
        errors.push(`${prefix}.max must be an integer between 1 and 100`)
      }
      if (typeof lo === "number" && typeof hi === "number" && lo > hi) {
        errors.push(`${prefix}.min cannot exceed max`)
      }
      if (nf.default !== undefined && (!isFiniteIntInRange(nf.default, lo, hi))) {
        errors.push(`${prefix}.default must be an integer between min and max`)
      }
    } else if (type === "choice") {
      const cf = rawField as unknown as ChoiceField
      if (
        cf.display !== undefined &&
        (typeof cf.display !== "string" || !KNOWN_CHOICE_DISPLAYS.has(cf.display))
      ) {
        errors.push(`${prefix}.display must be pill, swatch, or image`)
      }
      validateOptions(cf.options, prefix, errors)
    } else if (type === "list") {
      const lf = rawField as unknown as ListField
      validateOptions(lf.options, prefix, errors)
    } else if (type === "photo") {
      const pf = rawField as unknown as PhotoField
      if (pf.minPx !== undefined && !isFiniteIntInRange(pf.minPx, 1, 20000)) {
        errors.push(`${prefix}.minPx must be an integer between 1 and 20000`)
      }
      if (pf.cutout !== undefined && typeof pf.cutout !== "boolean") {
        errors.push(`${prefix}.cutout must be a boolean`)
      }
      if (pf.later !== undefined && typeof pf.later !== "boolean") {
        errors.push(`${prefix}.later must be a boolean`)
      }
      if (pf.allowLowResolution !== undefined && typeof pf.allowLowResolution !== "boolean") {
        errors.push(`${prefix}.allowLowResolution must be a boolean`)
      }
    }

    fieldMap.set(id, rawField as unknown as PersonaliserField)
  }

  // Validate all field references (fontFrom, colorFrom, layouts)
  for (const ref of refChecks) {
    const target = fieldMap.get(ref.targetField)
    if (!target) {
      errors.push(`${ref.source}: references unknown field "${ref.targetField}"`)
    } else if (ref.requireChoiceOrList && target.type !== "choice" && target.type !== "list") {
      errors.push(`${ref.source}: must reference a choice or list field`)
    }
  }

  // Validate `when.field` references and detect dependency cycles via DFS topological sort
  const visitState = new Map<string, 0 | 1 | 2>() // 0 = unvisited, 1 = visiting, 2 = visited
  const order: string[] = []

  for (const field of fieldMap.values()) {
    if (field.when?.field) {
      if (!fieldMap.has(field.when.field)) {
        errors.push(`fields.${field.id}.when.field: references unknown field "${field.when.field}"`)
      } else if (field.when.field === field.id) {
        errors.push(`fields.${field.id}.when.field: self-referencing cycle`)
      }
    }
  }

  const visit = (id: string, stack: string[]): void => {
    const state = visitState.get(id) ?? 0
    if (state === 2) return
    if (state === 1) {
      errors.push(`Dependency cycle detected in field conditions: ${[...stack, id].join(" -> ")}`)
      return
    }
    visitState.set(id, 1)
    const field = fieldMap.get(id)
    const depId = field?.when?.field
    if (depId && depId !== id && fieldMap.has(depId)) {
      visit(depId, [...stack, id])
    }
    visitState.set(id, 2)
    order.push(id)
  }

  for (const id of fieldMap.keys()) {
    visit(id, [])
  }

  if (errors.length > 0) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    config: raw as unknown as PersonaliserConfig,
    order,
  }
}

export function assertValidPersonaliserConfig(raw: unknown): ConfigValidationSuccess {
  const res = validatePersonaliserConfig(raw)
  if (!res.ok) {
    throw new Error(`Invalid personalizer config: ${res.errors.join("; ")}`)
  }
  return res
}
