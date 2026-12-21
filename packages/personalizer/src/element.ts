import { computeConfigFingerprint } from "./fingerprint.js"
import {
  clamp,
  DEFAULT_TEXT_MAX_LENGTH,
  formatAnswersSummary,
  isFieldCounted,
  isFieldRequired,
  MAX_UPLOAD_BYTES,
  resolveAssetUrl,
  resolveEffectiveLayer,
  resolveOptionIndex,
  resolveStageBaseImage,
  resolveStageLayout,
  resolveVisibleFields,
  sanitizeText,
  validatePersonaliserData,
} from "./logic.js"
import {
  buildFontStackMap,
  computeMaxAllowedTextWidth,
  escXml,
  STAGE_W,
} from "./preview.js"
import { createNullProtoMap, validatePersonaliserConfig } from "./schema.js"
import {
  fitTextToWidth,
  resolveFontTtfUrl,
  resolveLayerMinFontSize,
  type GlyphWidthMeasurer,
  type ParsedFontMetrics,
} from "./text-fit-core.js"
import type {
  AnswerSummaryItem,
  ChoiceField,
  CountField,
  LayerConfig,
  ListField,
  PersonaliserChangeDetail,
  PersonaliserConfig,
  PersonaliserData,
  PersonaliserField,
  PhotoDataValue,
  PhotoField,
  PhotoUploadHandler,
  PrintArea,
  TextField,
} from "./types.js"

const FONT_METRICS_CACHE = new Map<string, Promise<ParsedFontMetrics | null>>()

function loadFontMetricsFromUrl(url: string, family: string): Promise<ParsedFontMetrics | null> {
  const ttfUrl = resolveFontTtfUrl(url)
  const existing = FONT_METRICS_CACHE.get(ttfUrl)
  if (existing) return existing
  if (typeof fetch !== "function") {
    return Promise.resolve(null)
  }
  const promise = Promise.all([fetch(ttfUrl), import("./text-fit.js")])
    .then(async ([res, textFitMod]) => {
      if (!res.ok) return null
      const buf = await res.arrayBuffer()
      return textFitMod.parseFontMetrics(buf, family)
    })
    .catch(() => null)
  FONT_METRICS_CACHE.set(ttfUrl, promise)
  return promise
}

const SVG_NS = "http://www.w3.org/2000/svg"
const ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
])

const ICONS = {
  check: '<path d="M20 6 9 17l-5-5"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  minus: '<path d="M5 12h14"/>',
  upload:
    '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/>',
  alert:
    '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  ok: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  expand:
    '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" x2="14" y1="3" y2="10"/><line x1="3" x2="10" y1="21" y2="14"/>',
  scissors:
    '<circle cx="6" cy="6" r="3"/><path d="M8.12 8.12 12 12"/><path d="M20 4 8.12 15.88"/><circle cx="6" cy="18" r="3"/><path d="M14.8 14.8 20 20"/>',
  retry: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
} as const

function iconSvg(name: keyof typeof ICONS, cls = ""): string {
  return `<svg class="pod-pz-icon ${cls}" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICONS[name]}</svg>`
}

function svgEl(name: string, attrs: Record<string, string | number | null | undefined> = {}): SVGElement {
  const el = document.createElementNS(SVG_NS, name)
  for (const [k, v] of Object.entries(attrs)) {
    if (v != null) el.setAttribute(k, String(v))
  }
  return el
}

function fillTemplate(tpl: string, vars: Record<string, string | number>): string {
  return tpl.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ""))
}

const STRINGS = {
  title: "Make it yours",
  progress: "{done} of {total} details added",
  progress_done: "All details added",
  optional: "Optional",
  view_design: "Your design preview",
  enlarge: "Enlarge preview",
  close_preview: "Close enlarged preview",
  preview_note: "The preview is a guide. Print colors can vary slightly.",
  placeholder_photo: "Your photo",
  error_required: "Add {label} to continue.",
  error_choice: "Choose {label} to continue.",
  error_photo: "Upload {label} to continue.",
  stale_option: "Your previous selection is no longer available. Choose a new option.",
  stripped: "Emoji and symbols cannot be printed, so they were removed.",
  text_small: "This is long, so it will print small. A shorter line is easier to read.",
  photo_choose: "Choose a photo",
  photo_hint: "JPG, PNG, or WebP up to 20 MB. A clear, well-lit photo prints best.",
  photo_remove: "Remove photo",
  photo_change: "Change photo",
  photo_uploading: "Uploading photo...",
  photo_upload_failed: "Photo upload failed. Please try again.",
  photo_bad_type: "That file is not a supported photo. Choose a JPG, PNG, or WebP.",
  photo_too_big: "That photo is over 20 MB. Choose a smaller one.",
  photo_small: "This photo is small ({w} x {h}) and may print blurry.",
  photo_zoom: "Zoom",
  photo_x: "Move left / right",
  photo_y: "Move up / down",
  photo_drag: "Drag the photo on the preview to position it.",
  photo_later: "Send my photo after checkout",
  photo_later_hint: "We will email an upload link right after your order is placed.",
  photo_guide: "Photo tips for sharp printing",
  photo_tip_1: "Use a bright, sharp photo taken in daylight.",
  photo_tip_2: "Avoid screenshots or heavily compressed downloads.",
  photo_tip_3: "Leave a little space around faces and pets.",
  photo_tip_4: "You can drag and zoom inside the preview frame.",
  bg_remove: "Remove background",
  bg_working: "Removing background...",
  bg_undo: "Restore original",
  bg_done: "Background removed.",
  bg_fail: "This photo has a busy background, so it was kept as-is.",
  fewer: "Fewer",
  more: "More",
} as const

interface PhotoLocalState {
  id: string
  url: string
  previewUrl: string
  name: string
  w: number
  h: number
  zoom: number
  px: number
  py: number
  small: boolean
  busy: boolean
  uploading: boolean
  file?: File
  original?: {
    id: string
    url: string
    previewUrl: string
    w: number
    h: number
    file?: File
  }
}

let uidCounter = 0

/**
 * Input placeholders show a sample answer, never a pre-filled one. The "e.g. " prefix makes the
 * sample read as an example so an empty field does not look already filled in.
 */
export function examplePlaceholder(sample: string | null | undefined): string {
  const text = typeof sample === "string" ? sample.trim() : ""
  if (!text) return ""
  if (/^e\.g\.\s/i.test(text)) return text
  return `e.g. ${text}`
}

const BaseElement = (
  typeof HTMLElement !== "undefined" ? HTMLElement : (class {} as unknown as typeof HTMLElement)
) as typeof HTMLElement

export class PodPersonalizer extends BaseElement {
  private _config: PersonaliserConfig | null = null
  private _printArea: PrintArea | null = null
  private _initialData: PersonaliserData | null = null
  private _sampleValues: Record<string, unknown> | null = null
  private _variantOptions: Record<string, string> | null = null
  private _baseImage = ""
  private _uploadHandler: PhotoUploadHandler | null = null
  private _photoUrlResolver: ((id: string) => string) | null = null
  private _hideStage = false
  private _integrated = false
  private _configErrors: string[] = []

  private _uid = `podpz-${++uidCounter}`
  private _fields: PersonaliserField[] = []
  private _byId: Record<string, PersonaliserField> = createNullProtoMap<PersonaliserField>()
  private _values: Record<string, string | number | null> = createNullProtoMap<string | number | null>()
  private _photos: Record<string, PhotoLocalState> = createNullProtoMap<PhotoLocalState>()
  private _later: Record<string, boolean> = createNullProtoMap<boolean>()
  private _errors: Record<string, string> = createNullProtoMap<string>()
  private _notes: Record<string, string> = createNullProtoMap<string>()
  private _fontStacks: Record<string, string> = createNullProtoMap<string>()
  private _fontMetrics: Record<string, ParsedFontMetrics> = createNullProtoMap<ParsedFontMetrics>()
  private _fingerprint = ""
  private _stageH = STAGE_W
  private _touched = false
  private _fontsLoadingStarted = false
  private _connected = false

  private _svg: SVGSVGElement | null = null
  private _dialog: HTMLDialogElement | null = null
  private _dialogSvg: SVGSVGElement | null = null
  private _onDocClick: ((e: MouseEvent) => void) | null = null
  private _previewStatusTimer: number | null = null
  private _lastAnnouncedDataJson = ""

  get config(): PersonaliserConfig | null {
    return this._config
  }

  set config(val: PersonaliserConfig | null) {
    this._configErrors = []
    if (val) {
      const check = validatePersonaliserConfig(val)
      if (!check.ok) {
        this._config = null
        this._configErrors = check.errors
        this._fingerprint = ""
      } else {
        this._config = structuredClone(val)
        this._fingerprint = computeConfigFingerprint(this._config)
      }
    } else {
      this._config = null
      this._fingerprint = ""
    }
    this._initState()
    if (this._connected) {
      this._renderAll()
      this._emitChange(false)
    }
  }

  get sampleValues(): Record<string, unknown> | null {
    return this._sampleValues
  }

  set sampleValues(val: Record<string, unknown> | null) {
    this._sampleValues = val ? structuredClone(val) : null
    if (this._connected && this._config) {
      this._renderAll()
    }
  }

  get variantOptions(): Record<string, string> | null {
    return this._variantOptions
  }

  set variantOptions(val: Record<string, string> | null) {
    this._variantOptions = val ? { ...val } : null
    if (this._connected && this._config) {
      this._drawStage()
    }
  }

  get integrated(): boolean {
    return this._integrated
  }

  set integrated(val: boolean) {
    const next = Boolean(val)
    if (next === this._integrated) return
    this._integrated = next
    if (this._connected && this._config) {
      this._renderAll()
    }
  }

  get printArea(): PrintArea | null {
    return this._printArea
  }

  set printArea(val: PrintArea | null) {
    this._printArea = val ? { ...val } : null
    if (this._connected && this._config) {
      this._drawStage()
    }
  }

  get initialData(): PersonaliserData | null {
    return this._initialData
  }

  set initialData(val: PersonaliserData | null) {
    this._initialData = val ? structuredClone(val) : null
    if (this._config) {
      this._initState()
      if (this._connected) {
        this._renderAll()
        this._emitChange(false)
      }
    }
  }

  get baseImage(): string {
    return this._baseImage
  }

  set baseImage(val: string) {
    this._baseImage = val || ""
    if (this._connected && this._config) {
      this._drawStage()
    }
  }

  get uploadHandler(): PhotoUploadHandler | null {
    return this._uploadHandler
  }

  set uploadHandler(fn: PhotoUploadHandler | null) {
    this._uploadHandler = fn
  }

  get photoUrlResolver(): ((id: string) => string) | null {
    return this._photoUrlResolver
  }

  set photoUrlResolver(fn: ((id: string) => string) | null) {
    this._photoUrlResolver = fn
    if (this._connected && this._config) {
      this._applyPhotoUrls()
      this._update()
    }
  }

  get hideStage(): boolean {
    return this._hideStage
  }

  set hideStage(val: boolean) {
    this._hideStage = Boolean(val)
    if (this._connected && this._config) {
      this._renderAll()
    }
  }

  connectedCallback(): void {
    this._connected = true
    if (this._config) {
      this._renderAll()
      this._emitChange(false)
    }
  }

  disconnectedCallback(): void {
    this._connected = false
    if (this._previewStatusTimer !== null) {
      window.clearTimeout(this._previewStatusTimer)
      this._previewStatusTimer = null
    }
    if (this._onDocClick) {
      document.removeEventListener("click", this._onDocClick)
      this._onDocClick = null
    }
    this._revokePhotoUrls()
    this._dialog?.remove()
    this._dialog = null
  }

  clonePreviewSvg(): SVGSVGElement | null {
    if (!this._svg) return null
    const clone = this._svg.cloneNode(true) as SVGSVGElement
    const prefix = `pzthumb-${++uidCounter}-`
    const idMap = new Map<string, string>()
    clone.querySelectorAll("[id]").forEach((node) => {
      const oldId = node.getAttribute("id")
      if (oldId) {
        const nextId = `${prefix}${oldId}`
        idMap.set(oldId, nextId)
        node.setAttribute("id", nextId)
      }
    })
    if (idMap.size > 0) {
      const allNodes = clone.querySelectorAll("*")
      allNodes.forEach((node) => {
        for (const attr of ["clip-path", "mask", "filter", "fill", "stroke", "href", "xlink:href"]) {
          const val = node.getAttribute(attr)
          if (!val) continue
          let updated = val
          for (const [oldId, nextId] of idMap.entries()) {
            if (updated.includes(`#${oldId}`)) {
              updated = updated.replaceAll(`#${oldId}`, `#${nextId}`)
            }
          }
          if (updated !== val) node.setAttribute(attr, updated)
        }
      })
    }
    clone.removeAttribute("role")
    clone.removeAttribute("aria-label")
    clone.setAttribute("aria-hidden", "true")
    clone.setAttribute("focusable", "false")
    return clone
  }

  setData(data: PersonaliserData | null): void {
    this.initialData = data
  }

  getState(): PersonaliserChangeDetail & { summary: AnswerSummaryItem[] } {
    if (this._configErrors.length > 0) {
      return { valid: false, data: {}, fingerprint: "", missing: [], summary: [] }
    }
    if (!this._config) {
      return { valid: true, data: {}, fingerprint: "", missing: [], summary: [] }
    }
    const serialized = this._serializeData()
    const check = validatePersonaliserData(this._config, serialized)
    return {
      valid: check.valid,
      data: check.valid ? check.normalizedData : serialized,
      fingerprint: this._fingerprint,
      missing: check.missing,
      summary: formatAnswersSummary(this._config, serialized),
    }
  }

  validate(showErrors = true): PersonaliserChangeDetail & { errors: Record<string, string> } {
    if (this._configErrors.length > 0) {
      return {
        valid: false,
        data: {},
        fingerprint: "",
        missing: [],
        errors: { _root: this._configErrors[0] },
      }
    }
    if (!this._config) {
      return { valid: true, data: {}, fingerprint: "", missing: [], errors: {} }
    }
    const serialized = this._serializeData()
    const check = validatePersonaliserData(this._config, serialized)
    if (showErrors) {
      this._errors = Object.assign(createNullProtoMap<string>(), check.errors)
      this._update()
      if (!check.valid) {
        this.focusFirstError()
      }
    }
    return {
      valid: check.valid,
      data: check.valid ? check.normalizedData : serialized,
      fingerprint: this._fingerprint,
      missing: check.missing,
      errors: check.errors,
    }
  }

  private _syncStickyPreviewOffset(): number {
    if (!this._integrated || this._hideStage) return 0
    const stageCol = this.querySelector<HTMLElement>(".pod-pz__stage-col")
    if (!stageCol) return 0
    const rect = stageCol.getBoundingClientRect()
    const h = Math.ceil(rect.height)
    if (h > 0) {
      this.style.setProperty("--pod-pz-sticky-height", `${h}px`)
    }
    return h
  }

  private _focusAndRevealField(li: HTMLElement | null, target: HTMLElement | null): void {
    if (!li && !target) return
    this._syncStickyPreviewOffset()
    if (target) {
      target.focus({ preventScroll: true })
    }
    const scrollTarget = li ?? target
    scrollTarget?.scrollIntoView?.({ behavior: "auto", block: "start" })
  }

  focusFirstError(): void {
    for (const f of this._fields) {
      if (!this._isVisible(f)) continue
      if (this._errors[f.id]) {
        const li = this._li(f)
        const target = li?.querySelector<HTMLElement>(
          "[data-input], [data-choice], [data-listbox-trigger], [data-file], button"
        ) ?? null
        this._focusAndRevealField(li, target)
        return
      }
    }
  }

  focusFirstMissing(): void {
    for (const f of this._fields) {
      if (!this._isVisible(f) || !isFieldRequired(f)) continue
      if (!this._isFilled(f) || this._errors[f.id]) {
        const li = this._li(f)
        const target = li?.querySelector<HTMLElement>(
          "[data-input], [data-choice], [data-listbox-trigger], [data-file], button"
        ) ?? null
        this._focusAndRevealField(li, target)
        return
      }
    }
    this.focusFirstError()
  }

  private _loadTemplateFonts(): void {
    if (this._fontsLoadingStarted) return
    const fonts = this._config?.fonts
    if (!Array.isArray(fonts) || fonts.length === 0) return
    this._fontsLoadingStarted = true
    const targetConfig = this._config
    for (const f of fonts) {
      if (!f.key || !f.url) continue
      const key = f.key
      void loadFontMetricsFromUrl(f.url, f.family).then((metrics) => {
        if (!metrics || this._config !== targetConfig) return
        this._fontMetrics[key] = metrics
        if (this._connected && this._svg) {
          this._drawStage()
        }
      })
    }
  }

  private _revokePhotoUrls(): void {
    for (const p of Object.values(this._photos)) {
      if (p.previewUrl.startsWith("blob:")) URL.revokeObjectURL(p.previewUrl)
      if (p.original?.previewUrl.startsWith("blob:")) {
        URL.revokeObjectURL(p.original.previewUrl)
      }
    }
  }

  private _initState(): void {
    this._revokePhotoUrls()
    this._fields = Array.isArray(this._config?.fields) ? this._config.fields : []
    this._byId = createNullProtoMap<PersonaliserField>()
    this._values = createNullProtoMap<string | number | null>()
    this._photos = createNullProtoMap<PhotoLocalState>()
    this._later = createNullProtoMap<boolean>()
    this._errors = createNullProtoMap<string>()
    this._notes = createNullProtoMap<string>()
    this._touched = Boolean(this._initialData && Object.keys(this._initialData).length > 0)
    this._fontsLoadingStarted = false
    this._fontStacks = this._config ? buildFontStackMap(this._config) : createNullProtoMap<string>()
    this._fontMetrics = createNullProtoMap<ParsedFontMetrics>()
    if (this._touched) {
      this._loadTemplateFonts()
    }

    for (const f of this._fields) {
      this._byId[f.id] = f
      const hasInit =
        this._initialData !== null &&
        Object.prototype.hasOwnProperty.call(this._initialData, f.id)
      const initVal = hasInit ? this._initialData![f.id] : undefined

      if (f.type === "text") {
        // Required (and optional) text fields start empty on a fresh page; sample/default
        // values are shown as placeholders and ghost text in the preview until typed.
        this._values[f.id] =
          typeof initVal === "string"
            ? sanitizeText(initVal).value.slice(0, f.max ?? DEFAULT_TEXT_MAX_LENGTH)
            : ""
      } else if (f.type === "count") {
        const lo = f.min ?? 1
        const hi = f.max ?? 10
        const raw = typeof initVal === "number" && Number.isInteger(initVal) ? initVal : f.default ?? lo
        this._values[f.id] = clamp(raw, lo, hi)
      } else if (f.type === "choice" || f.type === "list") {
        let resolved: number | null = null
        if (hasInit && initVal !== undefined && initVal !== null) {
          resolved = resolveOptionIndex(f, initVal)
          // Never silently fall back to options[0] when editing a saved choice whose option disappeared.
          if (resolved === null) {
            this._errors[f.id] = STRINGS.stale_option
          }
        } else if (f.preselect !== false && f.options.length > 0) {
          resolved = 0
        }
        this._values[f.id] = resolved
      } else if (f.type === "photo") {
        this._values[f.id] = null
        if (initVal === "later" && f.later) {
          this._later[f.id] = true
        } else if (initVal && typeof initVal === "object" && !Array.isArray(initVal)) {
          const pv = initVal as PhotoDataValue
          if (pv.id) {
            const url = this._photoUrlResolver ? this._photoUrlResolver(pv.id) : ""
            this._photos[f.id] = {
              id: pv.id,
              url,
              previewUrl: url,
              name: "Uploaded photo",
              w: 1000,
              h: 1000,
              zoom: pv.zoom ?? 1,
              px: pv.x ?? 0,
              py: pv.y ?? 0,
              small: false,
              busy: false,
              uploading: false,
            }
          }
        }
      }
    }
  }

  private _sampleTextFor(f: TextField): string {
    const rawSample =
      this._sampleValues && Object.prototype.hasOwnProperty.call(this._sampleValues, f.id)
        ? this._sampleValues[f.id]
        : undefined
    if (typeof rawSample === "string" && rawSample.trim()) return rawSample.trim()
    if (typeof f.default === "string" && f.default.trim()) return f.default.trim()
    if (typeof f.placeholder === "string" && f.placeholder.trim()) return f.placeholder.trim()
    return ""
  }

  private _applyPhotoUrls(): void {
    if (!this._photoUrlResolver) return
    for (const p of Object.values(this._photos)) {
      if (p.id && !p.previewUrl) {
        const resolved = this._photoUrlResolver(p.id)
        p.url = resolved
        p.previewUrl = resolved
      }
    }
  }

  private _visibleFieldIds(): Set<string> {
    if (!this._config) return new Set()
    const visible = resolveVisibleFields(this._config, this._values)
    return new Set(visible.map((f) => f.id))
  }

  private _isVisible(f: PersonaliserField): boolean {
    return this._visibleFieldIds().has(f.id)
  }

  private _isFilled(f: PersonaliserField): boolean {
    const v = this._values[f.id]
    if (f.type === "text") return typeof v === "string" && v.trim().length > 0
    if (f.type === "photo") {
      const p = this._photos[f.id]
      return Boolean((p && p.id && !p.uploading) || this._later[f.id])
    }
    if (f.type === "choice" || f.type === "list") return typeof v === "number"
    return true
  }

  private _hasShopperInput(): boolean {
    const visible = this._fields.filter((f) => this._isVisible(f))
    let hasTextOrPhoto = false
    for (const f of visible) {
      if (f.type === "text") {
        hasTextOrPhoto = true
        const v = this._values[f.id]
        if (typeof v === "string" && v.trim().length > 0) return true
      } else if (f.type === "photo") {
        hasTextOrPhoto = true
        const p = this._photos[f.id]
        if ((p && p.id) || this._later[f.id]) return true
      }
    }
    return !hasTextOrPhoto && this._touched
  }

  private _progress(): { done: number; total: number } {
    const req = this._fields.filter((f) => this._isVisible(f) && isFieldRequired(f))
    const shown = req.filter((f) => isFieldCounted(f))
    return {
      done: shown.filter((f) => this._isFilled(f)).length,
      total: shown.length,
    }
  }

  private _serializeData(): PersonaliserData {
    const data: PersonaliserData = {}
    for (const f of this._fields) {
      if (!this._isVisible(f)) continue
      const v = this._values[f.id]
      if (f.type === "text") {
        const trimmed = typeof v === "string" ? v.trim() : ""
        if (trimmed) data[f.id] = trimmed
      } else if (f.type === "count") {
        if (typeof v === "number") data[f.id] = v
      } else if (f.type === "choice" || f.type === "list") {
        if (typeof v === "number" && f.options[v]) {
          const opt = f.options[v]
          data[f.id] = [v, String(opt.value ?? opt.label)]
        }
      } else if (f.type === "photo") {
        if (this._later[f.id] && f.later) {
          data[f.id] = "later"
        } else {
          const p = this._photos[f.id]
          if (p && p.id && !p.uploading) {
            data[f.id] = {
              id: p.id,
              zoom: Number(p.zoom.toFixed(3)),
              x: Number(p.px.toFixed(3)),
              y: Number(p.py.toFixed(3)),
              cut: Boolean(p.original),
            }
          }
        }
      }
    }
    return data
  }

  private _announcePreviewUpdated(): void {
    const statusEl = this.querySelector<HTMLElement>("[data-preview-status]")
    if (!statusEl) return
    if (this._previewStatusTimer !== null) {
      window.clearTimeout(this._previewStatusTimer)
      this._previewStatusTimer = null
    }
    statusEl.textContent = "Updated"
    statusEl.dataset.state = "updated"
    this._previewStatusTimer = window.setTimeout(() => {
      this._previewStatusTimer = null
      statusEl.textContent = ""
      delete statusEl.dataset.state
    }, 2200)
  }

  private _emitChange(fromUser = true): void {
    const state = this.getState()
    const nextJson = JSON.stringify(state.data)
    if (fromUser && nextJson !== this._lastAnnouncedDataJson) {
      this._announcePreviewUpdated()
    }
    this._lastAnnouncedDataJson = nextJson
    this.dispatchEvent(
      new CustomEvent<PersonaliserChangeDetail>("change", {
        detail: {
          valid: state.valid,
          data: state.data,
          fingerprint: state.fingerprint,
          missing: state.missing,
        },
        bubbles: true,
        composed: true,
      })
    )
  }

  private _fid(f: PersonaliserField, suffix = ""): string {
    return `${this._uid}-${f.id}${suffix}`
  }

  private _li(f: PersonaliserField): HTMLLIElement | null {
    return this.querySelector<HTMLLIElement>(
      `.pod-pz-field[data-field="${CSS.escape(f.id)}"]`
    )
  }

  private _renderAll(): void {
    if (!this._config) {
      this.innerHTML = ""
      return
    }
    const ratio = this._config.stage?.ratio || 1
    this._stageH = Math.round(STAGE_W / ratio)

    const stageMarkup = this._hideStage
      ? ""
      : `<div class="pod-pz__stage-col">
          <div class="pod-pz-stage__bar">
            <span class="pod-pz-stage__tags">
              <span class="pod-pz-stage__label" data-testid="live-preview-label">Live preview</span>
              <span class="pod-pz-stage__mode" data-preview-mode data-testid="preview-mode-tag" data-mode="example">Example</span>
            </span>
            <span class="pod-pz-stage__status" data-preview-status data-testid="live-preview-status" role="status" aria-live="polite" aria-atomic="true"></span>
          </div>
          <div class="pod-pz-stage" data-stage>
            <svg class="pod-pz-stage__svg" viewBox="0 0 ${STAGE_W} ${this._stageH}" role="img" aria-label="${escXml(STRINGS.view_design)}"></svg>
            <button class="pod-pz-iconbtn pod-pz-stage__expand" type="button" data-expand aria-label="${escXml(STRINGS.enlarge)}">${iconSvg("expand")}</button>
          </div>
          <p class="pod-pz-stage__note">${escXml(STRINGS.preview_note)}</p>
        </div>`

    const fieldItems = this._fields
      .map(
        (f) =>
          `<li class="pod-pz-field" data-field="${escXml(f.id)}" data-type="${escXml(f.type)}">${this._fieldHtml(f)}</li>`
      )
      .join("")

    const layoutClass = this._hideStage
      ? "pod-pz-layout pod-pz-layout--form-only"
      : this._integrated
        ? "pod-pz-layout pod-pz-layout--integrated"
        : "pod-pz-layout"

    this.toggleAttribute("data-integrated", this._integrated)

    this.innerHTML = `<div class="${layoutClass}">
      ${stageMarkup}
      <div class="pod-pz__form-col">
        <div class="pod-pz__head">
          <h2 class="pod-pz__title">${escXml(this._config.title || STRINGS.title)}</h2>
          <p class="pod-pz__progress" data-progress aria-live="polite"></p>
        </div>
        <ol class="pod-pz__fields">${fieldItems}</ol>
      </div>
    </div>`

    this._svg = this.querySelector<SVGSVGElement>(".pod-pz-stage__svg")
    this._bindEvents()
    this._update()
    this._syncStickyPreviewOffset()
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => this._syncStickyPreviewOffset())
    }
  }

  private _labelHtml(
    f: PersonaliserField,
    tag: "label" | "legend" | "span" = "label",
    forId = true
  ): string {
    const badge =
      isFieldRequired(f) || f.type === "count"
        ? ""
        : `<span class="pod-pz-badge">${escXml(STRINGS.optional)}</span>`
    const attr =
      tag === "label" && forId
        ? ` for="${escXml(this._fid(f))}"`
        : ` id="${escXml(this._fid(f, "-label"))}"`
    const current =
      f.type === "choice" || f.type === "list"
        ? '<span class="pod-pz-label__value" data-current></span>'
        : ""
    return `<${tag} class="pod-pz-label"${attr}><span>${escXml(f.label)}</span>${current}${badge}<span class="pod-pz-field__check" data-field-check data-testid="field-check-${escXml(f.id)}" aria-hidden="true">${iconSvg("ok")}</span></${tag}>`
  }

  private _msgHtml(f: PersonaliserField): string {
    const hint = f.hint
      ? `<p class="pod-pz-hint" id="${escXml(this._fid(f, "-hint"))}">${escXml(f.hint)}</p>`
      : ""
    return `${hint}
      <p class="pod-pz-note" id="${escXml(this._fid(f, "-note"))}" data-note hidden></p>
      <p class="pod-pz-error" id="${escXml(this._fid(f, "-err"))}" data-error role="alert" hidden></p>`
  }

  private _describedBy(f: PersonaliserField): string {
    return [
      f.hint ? this._fid(f, "-hint") : "",
      this._fid(f, "-note"),
      this._fid(f, "-err"),
    ]
      .filter(Boolean)
      .join(" ")
  }

  private _fieldHtml(f: PersonaliserField): string {
    if (f.type === "text") {
      const tf = f as TextField
      const max = tf.max ?? DEFAULT_TEXT_MAX_LENGTH
      const val = typeof this._values[tf.id] === "string" ? String(this._values[tf.id]) : ""
      const placeholderText = examplePlaceholder(this._sampleTextFor(tf))
      return `${this._labelHtml(tf)}
        <div class="pod-pz-input-wrap">
          <input class="pod-pz-input" id="${escXml(this._fid(tf))}" type="text" maxlength="${max}" value="${escXml(val)}"
            placeholder="${escXml(placeholderText)}" autocomplete="off" spellcheck="false"
            aria-describedby="${escXml(this._describedBy(tf))}"${isFieldRequired(tf) ? ' aria-required="true"' : ""} data-input />
          <span class="pod-pz-count" data-count aria-hidden="true">${val.length}/${max}</span>
        </div>${this._msgHtml(tf)}`
    }

    if (f.type === "choice") {
      const cf = f as ChoiceField
      const display = cf.display || "pill"
      const cur = this._values[cf.id]
      const opts = cf.options
        .map((o, i) => {
          const visual =
            display === "image" && (o.thumb || o.image)
              ? `<img class="pod-pz-opt__img" src="${escXml(resolveAssetUrl(o.thumb || o.image))}" alt="" width="64" height="64" loading="lazy" />`
              : display === "swatch"
                ? `<span class="pod-pz-opt__swatch" style="background-color:${escXml(o.value || "")}"></span>`
                : ""
          return `<label class="pod-pz-opt">
            <input class="pod-pz-opt__input" type="radio" name="${escXml(this._fid(cf))}" value="${i}"${cur === i ? " checked" : ""} data-choice />
            <span class="pod-pz-opt__box">${visual}<span class="pod-pz-opt__text">${escXml(o.label)}</span></span>
          </label>`
        })
        .join("")
      return `<fieldset class="pod-pz-choice" aria-describedby="${escXml(this._describedBy(cf))}">
          ${this._labelHtml(cf, "legend", false)}
          <div class="pod-pz-options pod-pz-options--${escXml(display)}">${opts}</div>
        </fieldset>${this._msgHtml(cf)}`
    }

    if (f.type === "list") {
      const lf = f as ListField
      const opts = lf.options
        .map(
          (o, i) =>
            `<li class="pod-pz-listbox__option" role="option" id="${escXml(this._fid(lf, `-o${i}`))}" data-index="${i}" aria-selected="false">${iconSvg("check", "pod-pz-listbox__tick")}<span>${escXml(o.label)}</span></li>`
        )
        .join("")
      return `${this._labelHtml(lf, "span", false)}
        <div class="pod-pz-listbox" data-listbox>
          <button class="pod-pz-listbox__trigger" type="button" id="${escXml(this._fid(lf))}" data-listbox-trigger
            aria-haspopup="listbox" aria-expanded="false" aria-controls="${escXml(this._fid(lf, "-list"))}"
            aria-labelledby="${escXml(this._fid(lf, "-label"))} ${escXml(this._fid(lf))}"
            aria-describedby="${escXml(this._describedBy(lf))}">
            <span data-listbox-value></span>${iconSvg("chevron", "pod-pz-listbox__chevron")}
          </button>
          <ul class="pod-pz-listbox__list" role="listbox" id="${escXml(this._fid(lf, "-list"))}" tabindex="-1" aria-labelledby="${escXml(this._fid(lf, "-label"))}" hidden>${opts}</ul>
        </div>${this._msgHtml(lf)}`
    }

    if (f.type === "count") {
      const nf = f as CountField
      return `${this._labelHtml(nf, "span", false)}
        <div class="pod-pz-stepper" role="group" aria-labelledby="${escXml(this._fid(nf, "-label"))}">
          <button class="pod-pz-stepper__btn" type="button" data-step="-1" aria-label="${escXml(`${STRINGS.fewer} ${nf.label}`)}">${iconSvg("minus")}</button>
          <output class="pod-pz-stepper__value" data-count-value aria-live="polite">${escXml(String(this._values[nf.id] ?? nf.min ?? 1))}</output>
          <button class="pod-pz-stepper__btn" type="button" data-step="1" aria-label="${escXml(`${STRINGS.more} ${nf.label}`)}">${iconSvg("plus")}</button>
        </div>${this._msgHtml(nf)}`
    }

    if (f.type === "photo") {
      const pf = f as PhotoField
      const tips = pf.tips?.length
        ? pf.tips
        : [STRINGS.photo_tip_1, STRINGS.photo_tip_2, STRINGS.photo_tip_3, STRINGS.photo_tip_4]
      return `${this._labelHtml(pf)}
        <div class="pod-pz-drop" data-drop data-state="empty">
          <input class="pod-pz-file" id="${escXml(this._fid(pf))}" type="file"
            accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
            aria-describedby="${escXml(this._describedBy(pf))}" data-file />
          <div class="pod-pz-drop__empty">
            <span class="pod-pz-drop__icon">${iconSvg("upload")}</span>
            <span class="pod-pz-drop__cta">${escXml(STRINGS.photo_choose)}</span>
            <span class="pod-pz-drop__hint">${escXml(pf.hint || STRINGS.photo_hint)}</span>
          </div>
          <div class="pod-pz-drop__ready">
            <img class="pod-pz-drop__thumb" src="" alt="${escXml(`${pf.label} preview`)}" width="64" height="64" data-thumb hidden />
            <span class="pod-pz-drop__meta">
              <span class="pod-pz-drop__name" data-name></span>
              <span class="pod-pz-drop__change">${escXml(STRINGS.photo_change)}</span>
            </span>
          </div>
        </div>
        <div class="pod-pz-photo-tools" data-tools hidden>
          <div class="pod-pz-photo-tools__row">
            <button class="pod-pz-btn pod-pz-btn--ghost" type="button" data-remove>${iconSvg("x")}<span>${escXml(STRINGS.photo_remove)}</span></button>
            ${
              pf.cutout
                ? `<button class="pod-pz-btn pod-pz-btn--secondary" type="button" data-bg>${iconSvg("scissors")}<span data-bg-text>${escXml(STRINGS.bg_remove)}</span></button>
                   <button class="pod-pz-btn pod-pz-btn--ghost" type="button" data-bg-undo hidden>${iconSvg("retry")}<span>${escXml(STRINGS.bg_undo)}</span></button>`
                : ""
            }
          </div>
          <label class="pod-pz-range"><span class="pod-pz-range__label">${escXml(STRINGS.photo_zoom)}</span>
            <input class="pod-pz-range__input" type="range" min="1" max="3" step="0.01" value="1" data-adjust="zoom" /></label>
          <label class="pod-pz-range"><span class="pod-pz-range__label">${escXml(STRINGS.photo_x)}</span>
            <input class="pod-pz-range__input" type="range" min="-1" max="1" step="0.01" value="0" data-adjust="px" /></label>
          <label class="pod-pz-range"><span class="pod-pz-range__label">${escXml(STRINGS.photo_y)}</span>
            <input class="pod-pz-range__input" type="range" min="-1" max="1" step="0.01" value="0" data-adjust="py" /></label>
          <p class="pod-pz-hint">${escXml(STRINGS.photo_drag)}</p>
        </div>
        ${
          pf.later
            ? `<label class="pod-pz-check" data-later-wrap>
                <input class="pod-pz-check__input" type="checkbox" data-later aria-describedby="${escXml(this._fid(pf, "-later"))}" />
                <span class="pod-pz-check__box">${iconSvg("check")}</span>
                <span class="pod-pz-check__text">${escXml(STRINGS.photo_later)}</span>
              </label>
              <p class="pod-pz-hint" id="${escXml(this._fid(pf, "-later"))}" data-later-hint>${escXml(STRINGS.photo_later_hint)}</p>`
            : ""
        }
        <details class="pod-pz-tips">
          <summary class="pod-pz-tips__q"><span>${escXml(STRINGS.photo_guide)}</span>${iconSvg("chevron")}</summary>
          <ul class="pod-pz-tips__list">${tips.map((tip) => `<li>${iconSvg("check")}<span>${escXml(tip)}</span></li>`).join("")}</ul>
        </details>
        <p class="pod-pz-note" id="${escXml(this._fid(pf, "-note"))}" data-note hidden></p>
        <p class="pod-pz-error" id="${escXml(this._fid(pf, "-err"))}" data-error role="alert" hidden></p>`
    }

    return ""
  }

  private _bindEvents(): void {
    const expandBtn = this.querySelector<HTMLButtonElement>("[data-expand]")
    expandBtn?.addEventListener("click", () => this._openPreviewDialog())

    const formCol = this.querySelector<HTMLElement>(".pod-pz__form-col")
    if (formCol) {
      formCol.addEventListener("focusin", (e: FocusEvent) => {
        const target = e.target as HTMLElement | null
        if (target && target.matches("input, textarea, [data-listbox-btn]")) {
          this.setAttribute("data-field-focused", "true")
          this._syncStickyPreviewOffset()
        }
      })
      formCol.addEventListener("focusout", () => {
        window.setTimeout(() => {
          const active = document.activeElement as HTMLElement | null
          if (!active || !formCol.contains(active) || !active.matches("input, textarea, [data-listbox-btn]")) {
            this.removeAttribute("data-field-focused")
            this._syncStickyPreviewOffset()
          }
        }, 0)
      })
    }

    for (const f of this._fields) {
      const li = this._li(f)
      if (!li) continue

      if (f.type === "text") {
        const input = li.querySelector<HTMLInputElement>("[data-input]")
        input?.addEventListener("input", () => {
          this._touched = true
          this._loadTemplateFonts()
          const { value: clean, stripped } = sanitizeText(input.value)
          const limited = clean.slice(0, f.max ?? DEFAULT_TEXT_MAX_LENGTH)
          if (limited !== input.value) {
            const pos = Math.min(input.selectionStart ?? limited.length, limited.length)
            input.value = limited
            input.setSelectionRange?.(pos, pos)
          }
          this._values[f.id] = limited
          delete this._errors[f.id]
          if (stripped) {
            this._notes[f.id] = STRINGS.stripped
          } else if (this._notes[f.id] === STRINGS.stripped) {
            delete this._notes[f.id]
          }
          this._update()
          this._emitChange()
        })
      } else if (f.type === "choice") {
        li.querySelectorAll<HTMLInputElement>("[data-choice]").forEach((radio) => {
          radio.addEventListener("change", () => {
            if (!radio.checked) return
            this._touched = true
            this._loadTemplateFonts()
            this._values[f.id] = Number(radio.value)
            delete this._errors[f.id]
            this._update()
            this._emitChange()
          })
        })
      } else if (f.type === "count") {
        li.querySelectorAll<HTMLButtonElement>("[data-step]").forEach((btn) => {
          btn.addEventListener("click", () => {
            this._touched = true
            const delta = Number(btn.dataset.step || 0)
            const lo = f.min ?? 1
            const hi = f.max ?? 10
            const cur = Number(this._values[f.id] ?? lo)
            this._values[f.id] = clamp(cur + delta, lo, hi)
            delete this._errors[f.id]
            this._update()
            this._emitChange()
          })
        })
      } else if (f.type === "list") {
        this._bindListbox(f, li)
      } else if (f.type === "photo") {
        this._bindPhotoField(f, li)
      }
    }

    this._bindPhotoDrag()

    if (this._onDocClick) {
      document.removeEventListener("click", this._onDocClick)
    }
    this._onDocClick = (e: MouseEvent) => {
      if (!this.contains(e.target as Node)) {
        this._closeAllListboxes()
      }
    }
    document.addEventListener("click", this._onDocClick)
  }

  private _closeAllListboxes(): void {
    this.querySelectorAll<HTMLElement>("[data-listbox]").forEach((box) => {
      const trigger = box.querySelector<HTMLButtonElement>("[data-listbox-trigger]")
      const list = box.querySelector<HTMLUListElement>('[role="listbox"]')
      if (trigger) trigger.setAttribute("aria-expanded", "false")
      if (list) list.hidden = true
    })
  }

  private _bindListbox(f: ListField, li: HTMLLIElement): void {
    const box = li.querySelector<HTMLElement>("[data-listbox]")
    const trigger = box?.querySelector<HTMLButtonElement>("[data-listbox-trigger]")
    const list = box?.querySelector<HTMLUListElement>('[role="listbox"]')
    if (!box || !trigger || !list) return

    const options = [...list.querySelectorAll<HTMLLIElement>('[role="option"]')]
    let activeIdx = typeof this._values[f.id] === "number" ? Number(this._values[f.id]) : 0
    let typeBuffer = ""
    let typeTimer: ReturnType<typeof setTimeout> | null = null

    const setActive = (idx: number): void => {
      activeIdx = clamp(idx, 0, Math.max(0, options.length - 1))
      options.forEach((o, i) => o.classList.toggle("is-active", i === activeIdx))
      const optEl = options[activeIdx]
      if (optEl) list.setAttribute("aria-activedescendant", optEl.id)
    }

    const open = (): void => {
      this._closeAllListboxes()
      list.hidden = false
      trigger.setAttribute("aria-expanded", "true")
      setActive(typeof this._values[f.id] === "number" ? Number(this._values[f.id]) : 0)
      list.focus()
    }

    const close = (restoreFocus = false): void => {
      list.hidden = true
      trigger.setAttribute("aria-expanded", "false")
      if (restoreFocus) trigger.focus()
    }

    const commit = (idx: number): void => {
      this._touched = true
      this._values[f.id] = idx
      delete this._errors[f.id]
      close(true)
      this._update()
      this._emitChange()
    }

    trigger.addEventListener("click", (e) => {
      e.stopPropagation()
      if (list.hidden) open()
      else close(false)
    })

    trigger.addEventListener("keydown", (e) => {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
        e.preventDefault()
        open()
      }
    })

    list.addEventListener("click", (e) => {
      const opt = (e.target as HTMLElement).closest<HTMLLIElement>('[role="option"]')
      if (opt && opt.dataset.index != null) {
        commit(Number(opt.dataset.index))
      }
    })

    list.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault()
        setActive(activeIdx + 1)
      } else if (e.key === "ArrowUp") {
        e.preventDefault()
        setActive(activeIdx - 1)
      } else if (e.key === "Home") {
        e.preventDefault()
        setActive(0)
      } else if (e.key === "End") {
        e.preventDefault()
        setActive(options.length - 1)
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault()
        commit(activeIdx)
      } else if (e.key === "Escape") {
        e.preventDefault()
        close(true)
      } else if (e.key === "Tab") {
        close(false)
      } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        typeBuffer += e.key.toLowerCase()
        if (typeTimer) clearTimeout(typeTimer)
        typeTimer = setTimeout(() => {
          typeBuffer = ""
        }, 600)
        const match = f.options.findIndex((o) => o.label.toLowerCase().startsWith(typeBuffer))
        if (match >= 0) setActive(match)
      }
    })
  }

  private _bindPhotoField(f: PhotoField, li: HTMLLIElement): void {
    const fileInput = li.querySelector<HTMLInputElement>("[data-file]")
    const removeBtn = li.querySelector<HTMLButtonElement>("[data-remove]")
    const bgBtn = li.querySelector<HTMLButtonElement>("[data-bg]")
    const bgUndoBtn = li.querySelector<HTMLButtonElement>("[data-bg-undo]")
    const laterBox = li.querySelector<HTMLInputElement>("[data-later]")

    fileInput?.addEventListener("change", () => {
      const file = fileInput.files?.[0]
      if (file) {
        void this._handlePhotoFile(f, file)
      }
    })

    removeBtn?.addEventListener("click", () => {
      const prev = this._photos[f.id]
      if (prev?.previewUrl.startsWith("blob:")) URL.revokeObjectURL(prev.previewUrl)
      if (prev?.original?.previewUrl.startsWith("blob:")) {
        URL.revokeObjectURL(prev.original.previewUrl)
      }
      delete this._photos[f.id]
      delete this._notes[f.id]
      delete this._errors[f.id]
      if (fileInput) fileInput.value = ""
      this._update()
      this._emitChange()
    })

    bgBtn?.addEventListener("click", () => {
      void this._runBackgroundCutout(f)
    })

    bgUndoBtn?.addEventListener("click", () => {
      const p = this._photos[f.id]
      if (!p?.original) return
      if (p.previewUrl.startsWith("blob:")) URL.revokeObjectURL(p.previewUrl)
      p.id = p.original.id
      p.url = p.original.url
      p.previewUrl = p.original.previewUrl
      p.w = p.original.w
      p.h = p.original.h
      p.file = p.original.file
      delete p.original
      delete this._notes[f.id]
      this._update()
      this._emitChange()
    })

    li.querySelectorAll<HTMLInputElement>("[data-adjust]").forEach((range) => {
      range.addEventListener("input", () => {
        const p = this._photos[f.id]
        if (!p) return
        const key = range.dataset.adjust as "zoom" | "px" | "py"
        p[key] = Number(range.value)
        this._drawStage()
        this._emitChange()
      })
    })

    laterBox?.addEventListener("change", () => {
      this._touched = true
      this._later[f.id] = laterBox.checked
      if (laterBox.checked) {
        delete this._errors[f.id]
      }
      this._update()
      this._emitChange()
    })
  }

  private async _handlePhotoFile(f: PhotoField, file: File): Promise<void> {
    this._touched = true
    delete this._errors[f.id]
    delete this._notes[f.id]

    if (file.type && !ALLOWED_IMAGE_TYPES.has(file.type)) {
      this._errors[f.id] = STRINGS.photo_bad_type
      this._update()
      this._emitChange()
      return
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      this._errors[f.id] = STRINGS.photo_too_big
      this._update()
      this._emitChange()
      return
    }

    const previewUrl = URL.createObjectURL(file)
    let w = 1000
    let h = 1000
    try {
      const bmp = await createImageBitmap(file)
      w = bmp.width
      h = bmp.height
      bmp.close()
    } catch {
      // Non-browser or unsupported preview format; server still validates
    }

    const minPx = f.minPx ?? 0
    const isSmall = minPx > 0 && Math.min(w, h) < minPx
    if (isSmall) {
      this._notes[f.id] = fillTemplate(STRINGS.photo_small, { w, h })
    }

    const prev = this._photos[f.id]
    if (prev?.previewUrl.startsWith("blob:")) URL.revokeObjectURL(prev.previewUrl)

    this._photos[f.id] = {
      id: "",
      url: "",
      previewUrl,
      name: file.name,
      w,
      h,
      zoom: 1,
      px: 0,
      py: 0,
      small: isSmall,
      busy: false,
      uploading: true,
      file,
    }
    delete this._later[f.id]
    this._notes[f.id] = STRINGS.photo_uploading
    this._update()
    this._emitChange()

    if (!this._uploadHandler) {
      this._photos[f.id].uploading = false
      this._errors[f.id] = STRINGS.photo_upload_failed
      delete this._notes[f.id]
      this._update()
      this._emitChange()
      return
    }

    try {
      const uploaded = await this._uploadHandler(file)
      const current = this._photos[f.id]
      if (!current) return
      current.id = uploaded.id
      current.url = uploaded.url
      current.w = uploaded.width || current.w
      current.h = uploaded.height || current.h
      current.uploading = false
      if (isSmall) {
        this._notes[f.id] = fillTemplate(STRINGS.photo_small, { w: current.w, h: current.h })
      } else {
        delete this._notes[f.id]
      }
      this._update()
      this._emitChange()
    } catch {
      const current = this._photos[f.id]
      if (current) {
        current.uploading = false
        current.id = ""
      }
      delete this._notes[f.id]
      this._errors[f.id] = STRINGS.photo_upload_failed
      this._update()
      this._emitChange()
    }
  }

  private async _runBackgroundCutout(f: PhotoField): Promise<void> {
    const p = this._photos[f.id]
    if (!p || !p.file || p.busy || p.uploading || !this._uploadHandler) return

    p.busy = true
    this._update()
    try {
      const { removeImageBackground } = await import("./cutout.js")
      const result = await removeImageBackground(p.file)
      if (!result) {
        this._notes[f.id] = STRINGS.bg_fail
        p.busy = false
        this._update()
        return
      }
      const cutFile = new File([result.blob], `${p.name.replace(/\.[^.]+$/, "")}-cutout.png`, {
        type: "image/png",
      })
      const uploaded = await this._uploadHandler(cutFile)
      const cutPreviewUrl = URL.createObjectURL(result.blob)
      p.original = {
        id: p.id,
        url: p.url,
        previewUrl: p.previewUrl,
        w: p.w,
        h: p.h,
        file: p.file,
      }
      p.id = uploaded.id
      p.url = uploaded.url
      p.previewUrl = cutPreviewUrl
      p.w = uploaded.width || result.width
      p.h = uploaded.height || result.height
      p.file = cutFile
      p.busy = false
      this._notes[f.id] = STRINGS.bg_done
      this._update()
      this._emitChange()
    } catch {
      p.busy = false
      this._notes[f.id] = STRINGS.bg_fail
      this._update()
    }
  }

  private _bindPhotoDrag(): void {
    const svg = this._svg
    if (!svg) return
    let drag: {
      fieldId: string
      startX: number
      startY: number
      origPx: number
      origPy: number
    } | null = null

    svg.addEventListener("pointerdown", (e) => {
      const group = (e.target as Element).closest<SVGGElement>("[data-photo]")
      if (!group) return
      const fieldId = group.dataset.photo
      if (!fieldId || !this._photos[fieldId]) return
      e.preventDefault()
      svg.setPointerCapture?.(e.pointerId)
      drag = {
        fieldId,
        startX: e.clientX,
        startY: e.clientY,
        origPx: this._photos[fieldId].px,
        origPy: this._photos[fieldId].py,
      }
    })

    svg.addEventListener("pointermove", (e) => {
      if (!drag) return
      const p = this._photos[drag.fieldId]
      if (!p) return
      const rect = svg.getBoundingClientRect()
      if (!rect.width || !rect.height) return
      const dx = ((e.clientX - drag.startX) / rect.width) * 2
      const dy = ((e.clientY - drag.startY) / rect.height) * 2
      p.px = clamp(drag.origPx + dx, -1, 1)
      p.py = clamp(drag.origPy + dy, -1, 1)
      const f = this._byId[drag.fieldId]
      if (f) {
        const li = this._li(f)
        const rx = li?.querySelector<HTMLInputElement>('[data-adjust="px"]')
        const ry = li?.querySelector<HTMLInputElement>('[data-adjust="py"]')
        if (rx) rx.value = String(p.px)
        if (ry) ry.value = String(p.py)
      }
      this._drawStage()
    })

    const endDrag = (): void => {
      if (!drag) return
      drag = null
      this._emitChange()
    }
    svg.addEventListener("pointerup", endDrag)
    svg.addEventListener("pointercancel", endDrag)
  }

  private _openPreviewDialog(): void {
    if (!this._dialog) {
      const dlg = document.createElement("dialog")
      dlg.className = "pod-pz-dialog"
      dlg.setAttribute("aria-label", STRINGS.view_design)
      dlg.innerHTML = `<div class="pod-pz-dialog__head">
          <h3 class="pod-pz-dialog__title">${escXml(STRINGS.view_design)}</h3>
          <button class="pod-pz-iconbtn" type="button" data-close aria-label="${escXml(STRINGS.close_preview)}">${iconSvg("x")}</button>
        </div>
        <div class="pod-pz-dialog__body">
          <svg class="pod-pz-dialog__svg" viewBox="0 0 ${STAGE_W} ${this._stageH}" role="img" aria-label="${escXml(STRINGS.view_design)}"></svg>
          <p class="pod-pz-stage__note">${escXml(STRINGS.preview_note)}</p>
        </div>`
      dlg.querySelector("[data-close]")?.addEventListener("click", () => dlg.close())
      dlg.addEventListener("click", (e) => {
        if (e.target === dlg) dlg.close()
      })
      document.body.appendChild(dlg)
      this._dialog = dlg
      this._dialogSvg = dlg.querySelector<SVGSVGElement>(".pod-pz-dialog__svg")
    }
    if (this._dialogSvg && this._svg) {
      this._dialogSvg.setAttribute("viewBox", this._svg.getAttribute("viewBox") || `0 0 ${STAGE_W} ${this._stageH}`)
      this._dialogSvg.innerHTML = this._svg.innerHTML
    }
    this._dialog.showModal?.()
  }

  private _pickOptionValue(fieldId?: string): string | null {
    if (!fieldId) return null
    const f = this._byId[fieldId]
    if (!f || (f.type !== "choice" && f.type !== "list")) return null
    const idx = this._values[fieldId]
    if (typeof idx === "number" && f.options[idx]) {
      return String(f.options[idx].value ?? f.options[idx].label)
    }
    return f.options[0] ? String(f.options[0].value ?? f.options[0].label) : null
  }

  private _shapeElement(
    kind: LayerConfig["shape"] | undefined,
    b: { x: number; y: number; w: number; h: number }
  ): SVGElement {
    if (kind === "circle") {
      return svgEl("circle", {
        cx: b.x + b.w / 2,
        cy: b.y + b.h / 2,
        r: Math.min(b.w, b.h) / 2,
      })
    }
    if (kind === "oval") {
      return svgEl("ellipse", {
        cx: b.x + b.w / 2,
        cy: b.y + b.h / 2,
        rx: b.w / 2,
        ry: b.h / 2,
      })
    }
    if (kind === "heart") {
      const { x, y, w, h } = b
      const d = `M ${x + w / 2} ${y + h * 0.96} C ${x + w * 0.08} ${y + h * 0.66} ${x} ${y + h * 0.36} ${x} ${y + h * 0.28} C ${x} ${y + h * 0.1} ${x + w * 0.14} ${y} ${x + w * 0.28} ${y} C ${x + w * 0.39} ${y} ${x + w * 0.46} ${y + h * 0.07} ${x + w / 2} ${y + h * 0.15} C ${x + w * 0.54} ${y + h * 0.07} ${x + w * 0.61} ${y} ${x + w * 0.72} ${y} C ${x + w * 0.86} ${y} ${x + w} ${y + h * 0.1} ${x + w} ${y + h * 0.28} C ${x + w} ${y + h * 0.36} ${x + w * 0.92} ${y + h * 0.66} ${x + w / 2} ${y + h * 0.96} Z`
      return svgEl("path", { d })
    }
    if (kind === "arch") {
      const { x, y, w, h } = b
      const r = Math.min(w / 2, h * 0.45)
      const d = `M ${x} ${y + h} L ${x} ${y + r} A ${w / 2} ${r} 0 0 1 ${x + w} ${y + r} L ${x + w} ${y + h} Z`
      return svgEl("path", { d })
    }
    return svgEl("rect", {
      x: b.x,
      y: b.y,
      width: b.w,
      height: b.h,
      rx: kind === "rounded" ? Math.min(b.w, b.h) * 0.08 : null,
    })
  }

  private _drawStage(): void {
    const svg = this._svg
    if (!svg || !this._config) return

    const areaCfg = this._config.stage?.area || { x: 0, y: 0, w: 100, h: 100 }
    const A = {
      x: (areaCfg.x / 100) * STAGE_W,
      y: (areaCfg.y / 100) * this._stageH,
      w: (areaCfg.w / 100) * STAGE_W,
      h: (areaCfg.h / 100) * this._stageH,
    }

    svg.textContent = ""
    const layout = resolveStageLayout(this._config, this._values)
    const base = resolveStageBaseImage(
      this._config,
      this._values,
      this._variantOptions,
      this._baseImage
    )

    svg.appendChild(
      svgEl("rect", { class: "pod-pz-stage__bg", width: STAGE_W, height: this._stageH })
    )
    if (base) {
      const stageWidth =
        typeof window !== "undefined" && window.innerWidth < 990 ? 240 : 640
      const stageHref =
        /^\/img\/.+\.(?:jpe?g|png|webp)$/i.test(base) && !base.includes("?")
          ? `${base}?w=${stageWidth}`
          : base
      svg.appendChild(
        svgEl("image", {
          href: stageHref,
          width: STAGE_W,
          height: this._stageH,
          preserveAspectRatio: "xMidYMid slice",
        })
      )
    }

    const defs = svgEl("defs")
    svg.appendChild(defs)
    const art = svgEl("g", { transform: `translate(${A.x} ${A.y})`, "data-art-layer": "true" })
    svg.appendChild(art)

    const fits: Array<{
      node: SVGTextElement
      maxW: number
      baseSize: number
      minSize: number
      fieldId: string | null
      yInArea: number
      fontKey: string
      rawText: string
      trackingEm: number
      upper: boolean
      maxLength?: number
    }> = []

    for (const f of this._fields) {
      const L = resolveEffectiveLayer(f, layout)
      if (!L || !this._isVisible(f)) continue

      if (f.type === "text") {
        const raw = typeof this._values[f.id] === "string" ? String(this._values[f.id]) : ""
        const isPh = !raw.trim()
        if (isPh && !isFieldRequired(f) && this._touched) continue
        const rawText = isPh ? this._sampleTextFor(f) || f.label : raw
        const content = L.upper ? rawText.toUpperCase() : rawText
        const fontKey = this._pickOptionValue(L.fontFrom) || L.font || "serif"
        const size = ((L.size || 8) / 100) * A.h
        const minSize = resolveLayerMinFontSize(L, A.h, size)
        const tx = ((L.x ?? 50) / 100) * A.w
        const ty = ((L.y ?? 50) / 100) * A.h
        const node = svgEl("text", {
          x: tx,
          y: ty,
          "data-text-field": f.id,
          "data-ghost": isPh ? "true" : null,
          "text-anchor": L.align || "middle",
          "dominant-baseline": "central",
          "font-family": this._fontStacks[fontKey] || this._fontStacks.serif,
          "font-size": size,
          "font-weight": L.weight || 400,
          "letter-spacing": L.tracking ? `${L.tracking}em` : null,
          fill: this._pickOptionValue(L.colorFrom) || L.color || "#222222",
          opacity: isPh ? 0.42 : 1,
          transform: L.rotate ? `rotate(${L.rotate} ${tx} ${ty})` : null,
        }) as SVGTextElement
        node.textContent = content
        art.appendChild(node)
        const maxW = computeMaxAllowedTextWidth(L, A.w, A.x, STAGE_W, this._printArea)
        fits.push({
          node,
          maxW,
          baseSize: size,
          minSize,
          fieldId: isPh ? null : f.id,
          yInArea: ty,
          fontKey,
          rawText,
          trackingEm: L.tracking ?? 0,
          upper: Boolean(L.upper),
          maxLength: f.max,
        })
      } else if (f.type === "choice" || f.type === "list") {
        const idx = this._values[f.id]
        const opt = typeof idx === "number" ? f.options[idx] : undefined
        if (opt?.image) {
          art.appendChild(
            svgEl("image", {
              href: resolveAssetUrl(opt.image),
              x: ((L.x ?? 0) / 100) * A.w,
              y: ((L.y ?? 0) / 100) * A.h,
              width: ((L.w ?? 100) / 100) * A.w,
              height: ((L.h ?? 100) / 100) * A.h,
              preserveAspectRatio: "xMidYMid meet",
            })
          )
        }
      } else if (f.type === "photo") {
        const box = {
          x: ((L.x ?? 0) / 100) * A.w,
          y: ((L.y ?? 0) / 100) * A.h,
          w: ((L.w ?? 100) / 100) * A.w,
          h: ((L.h ?? 100) / 100) * A.h,
        }
        const clipId = `${this._uid}-clip-${f.id}`
        const clip = svgEl("clipPath", { id: clipId })
        clip.appendChild(this._shapeElement(L.shape, box))
        defs.appendChild(clip)

        const p = this._photos[f.id]
        const src = p?.previewUrl || p?.url
        if (p && src) {
          const g = svgEl("g", {
            "clip-path": `url(#${clipId})`,
            class: "pod-pz-stage__photo",
            "data-photo": f.id,
          })
          const iw = p.w || box.w
          const ih = p.h || box.h
          const s = Math.max(box.w / iw, box.h / ih) * (p.zoom || 1)
          const w = iw * s
          const h = ih * s
          const ox = (w - box.w) / 2
          const oy = (h - box.h) / 2
          g.appendChild(
            svgEl("image", {
              href: src,
              x: box.x - ox + (p.px || 0) * ox,
              y: box.y - oy + (p.py || 0) * oy,
              width: w,
              height: h,
              preserveAspectRatio: "none",
            })
          )
          art.appendChild(g)
        } else {
          const ph = this._shapeElement(L.shape, box)
          ph.setAttribute("class", "pod-pz-stage__ph")
          art.appendChild(ph)
          const label = svgEl("text", {
            x: box.x + box.w / 2,
            y: box.y + box.h / 2,
            "text-anchor": "middle",
            "dominant-baseline": "central",
            "font-size": Math.min(box.w, box.h) * 0.11,
            class: "pod-pz-stage__phtext",
          })
          label.textContent = STRINGS.placeholder_photo
          art.appendChild(label)
        }
      }
    }

    // Shared exact text fitting using the same glyph-width fitter as the server print builder.
    // Never silently shrinks below `minSize`; flags overflowed text for manual review.
    const smallIds = new Set<string>()
    const paTop = this._printArea ? (this._printArea.y / 100) * this._stageH : A.y
    const paBottom = this._printArea
      ? ((this._printArea.y + this._printArea.h) / 100) * this._stageH
      : A.y + A.h

    for (const item of fits) {
      const { node, maxW, baseSize, minSize, fieldId, yInArea, fontKey, rawText, trackingEm, upper, maxLength } = item
      let effectiveBase = baseSize

      // Vertical constraint inside print area
      const yAbs = A.y + yInArea
      const maxHalfH = Math.max(6, Math.min(yAbs - paTop - 1, paBottom - yAbs - 1))
      if (effectiveBase > maxHalfH * 1.8) {
        effectiveBase = Math.max(minSize, maxHalfH * 1.8)
      }

      const loadedFont = this._fontMetrics[fontKey]
      const domMeasurer: GlyphWidthMeasurer | null = loadedFont
        ? loadedFont.measureTextWidth
        : (_txt, sz) => {
            node.setAttribute("font-size", sz.toFixed(2))
            try {
              return Math.max(
                typeof node.getComputedTextLength === "function" ? node.getComputedTextLength() : 0,
                typeof node.getBBox === "function" ? node.getBBox().width : 0
              )
            } catch {
              return 0
            }
          }

      const fit = fitTextToWidth({
        text: rawText,
        baseSize: effectiveBase,
        minSize,
        maxWidth: maxW,
        trackingEm,
        upper,
        maxLength,
        measurer: domMeasurer,
      })

      node.setAttribute("font-size", fit.fittedSize.toFixed(2))
      if (fit.overflowed) {
        node.setAttribute("data-manual-review", "true")
      } else {
        node.removeAttribute("data-manual-review")
      }

      if (fieldId && (fit.overflowed || fit.fittedSize / baseSize < 0.6)) {
        smallIds.add(fieldId)
      }
    }

    for (const f of this._fields) {
      if (f.type !== "text") continue
      const was = this._notes[f.id]
      if (smallIds.has(f.id) && !was) {
        this._notes[f.id] = STRINGS.text_small
      } else if (!smallIds.has(f.id) && was === STRINGS.text_small) {
        delete this._notes[f.id]
      }
      if (this._notes[f.id] !== was) {
        const note = this._li(f)?.querySelector<HTMLElement>("[data-note]")
        if (note && !this._errors[f.id]) {
          const msg = this._notes[f.id]
          note.hidden = !msg
          note.dataset.tone = "warning"
          note.innerHTML = msg ? `${iconSvg("alert")}<span>${escXml(msg)}</span>` : ""
        }
      }
    }

    if (this._dialog?.open && this._dialogSvg) {
      this._dialogSvg.innerHTML = svg.innerHTML
    }
  }

  private _update(): void {
    for (const f of this._fields) {
      const li = this._li(f)
      if (!li) continue
      const vis = this._isVisible(f)
      li.hidden = !vis
      const v = this._values[f.id]
      const current = li.querySelector<HTMLElement>("[data-current]")
      if (current && (f.type === "choice" || f.type === "list")) {
        current.textContent = typeof v === "number" && f.options[v] ? f.options[v].label : ""
      }

      if (f.type === "text") {
        const input = li.querySelector<HTMLInputElement>("[data-input]")
        const countEl = li.querySelector<HTMLElement>("[data-count]")
        const str = typeof v === "string" ? v : ""
        const max = f.max ?? DEFAULT_TEXT_MAX_LENGTH
        if (countEl) {
          countEl.textContent = `${str.length}/${max}`
          countEl.classList.toggle("is-full", str.length >= max)
        }
        if (input) {
          if (input.value !== str) input.value = str
          input.setAttribute("aria-invalid", String(Boolean(this._errors[f.id])))
        }
      } else if (f.type === "count") {
        const num = Number(v ?? f.min ?? 1)
        const out = li.querySelector<HTMLElement>("[data-count-value]")
        const dec = li.querySelector<HTMLButtonElement>('[data-step="-1"]')
        const inc = li.querySelector<HTMLButtonElement>('[data-step="1"]')
        if (out) out.textContent = String(num)
        if (dec) dec.disabled = num <= (f.min ?? 1)
        if (inc) inc.disabled = num >= (f.max ?? 10)
      } else if (f.type === "list") {
        const valEl = li.querySelector<HTMLElement>("[data-listbox-value]")
        if (valEl) {
          valEl.textContent =
            typeof v === "number" && f.options[v] ? f.options[v].label : f.placeholder || "Choose an option"
        }
        li.querySelectorAll<HTMLLIElement>('[role="option"]').forEach((opt, i) => {
          opt.setAttribute("aria-selected", String(i === v))
        })
      } else if (f.type === "photo") {
        const p = this._photos[f.id]
        const later = Boolean(this._later[f.id])
        const drop = li.querySelector<HTMLElement>("[data-drop]")
        if (drop) {
          drop.dataset.state = this._errors[f.id]
            ? "error"
            : p?.uploading
              ? "loading"
              : p
                ? "ready"
                : "empty"
          drop.hidden = later
        }
        const laterWrap = li.querySelector<HTMLElement>("[data-later-wrap]")
        const laterHint = li.querySelector<HTMLElement>("[data-later-hint]")
        const laterBox = li.querySelector<HTMLInputElement>("[data-later]")
        if (laterBox) laterBox.checked = later
        if (laterWrap) laterWrap.hidden = Boolean(p)
        if (laterHint) laterHint.hidden = Boolean(p)

        const tools = li.querySelector<HTMLElement>("[data-tools]")
        if (tools) tools.hidden = !p
        if (p) {
          const thumb = li.querySelector<HTMLImageElement>("[data-thumb]")
          const nameEl = li.querySelector<HTMLElement>("[data-name]")
          if (thumb) {
            const src = p.previewUrl || p.url
            if (src) thumb.src = src
            thumb.hidden = !src
          }
          if (nameEl) nameEl.textContent = p.name
          const bgBtn = li.querySelector<HTMLButtonElement>("[data-bg]")
          const bgUndo = li.querySelector<HTMLButtonElement>("[data-bg-undo]")
          if (bgBtn) {
            bgBtn.hidden = Boolean(p.original) || !p.file
            bgBtn.disabled = p.busy || p.uploading
            bgBtn.setAttribute("aria-busy", String(p.busy))
            const bgText = bgBtn.querySelector<HTMLElement>("[data-bg-text]")
            if (bgText) bgText.textContent = p.busy ? STRINGS.bg_working : STRINGS.bg_remove
          }
          if (bgUndo) bgUndo.hidden = !p.original
        }
      }

      const errEl = li.querySelector<HTMLElement>("[data-error]")
      if (errEl) {
        const msg = this._errors[f.id]
        errEl.hidden = !msg
        errEl.innerHTML = msg ? `${iconSvg("alert")}<span>${escXml(msg)}</span>` : ""
      }

      const noteEl = li.querySelector<HTMLElement>("[data-note]")
      if (noteEl) {
        const msg = this._errors[f.id] ? "" : this._notes[f.id]
        noteEl.hidden = !msg
        const isWarn =
          msg === STRINGS.stripped ||
          msg === STRINGS.text_small ||
          msg === STRINGS.bg_fail ||
          Boolean(this._photos[f.id]?.small && msg !== STRINGS.bg_done && msg !== STRINGS.photo_uploading)
        noteEl.dataset.tone =
          msg === STRINGS.bg_done ? "success" : isWarn ? "warning" : "info"
        noteEl.innerHTML = msg
          ? `${iconSvg(msg === STRINGS.bg_done ? "ok" : "alert")}<span>${escXml(msg)}</span>`
          : ""
      }

      const isCompleted =
        vis &&
        this._isFilled(f) &&
        (f.type === "text" || f.type === "photo" || (isFieldRequired(f) && this._touched))
      li.classList.toggle("is-done", isCompleted)
      const checkEl = li.querySelector<HTMLElement>("[data-field-check]")
      if (checkEl) {
        checkEl.dataset.complete = isCompleted ? "true" : "false"
      }
    }

    const modeEl = this.querySelector<HTMLElement>("[data-preview-mode]")
    if (modeEl) {
      const hasCustom = this._hasShopperInput()
      modeEl.textContent = hasCustom ? "Your design" : "Example"
      modeEl.dataset.mode = hasCustom ? "custom" : "example"
    }

    const pr = this._progress()
    const done = pr.total > 0 && pr.done >= pr.total
    const prog = this.querySelector<HTMLElement>("[data-progress]")
    if (prog) {
      if (pr.total === 0) {
        prog.hidden = true
      } else {
        prog.hidden = false
        const text = done ? STRINGS.progress_done : fillTemplate(STRINGS.progress, pr)
        prog.innerHTML = `${done ? iconSvg("ok") : ""}<span>${escXml(text)}</span>`
        prog.classList.toggle("is-done", done)
      }
    }

    this._drawStage()
  }
}

export function registerPodPersonalizer(): void {
  if (typeof customElements === "undefined") return
  if (!customElements.get("pod-personalizer")) {
    customElements.define("pod-personalizer", PodPersonalizer)
  }
}
