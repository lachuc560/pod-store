export interface PrintArea {
  x: number
  y: number
  w: number
  h: number
  width_in?: number
  height_in?: number
  dpi?: number
  transparent?: boolean
  /** Paper size per Size option value, when the sizes do not share one. */
  sizes?: Record<string, { width_in: number; height_in: number; dpi?: number }>
  /** "long-side": width_in is the longest side and the product's own shape gives the other. */
  shape?: "fixed" | "long-side"
}

/** Product face on the photo, in percent of the stage. A wrap may run past the photo. */
export interface PrintBox {
  x: number
  y: number
  w: number
  h: number
}

export interface StageArea {
  x: number
  y: number
  w: number
  h: number
}

export interface LayerConfig {
  x?: number
  y?: number
  w?: number
  h?: number
  size?: number
  minSize?: number
  maxWidth?: number
  font?: string
  fontFrom?: string
  color?: string
  colorFrom?: string
  weight?: number | string
  tracking?: number
  upper?: boolean
  align?: "start" | "middle" | "end"
  rotate?: number
  shape?: "rect" | "rounded" | "circle" | "oval" | "heart" | "arch"
}

export interface StageLayoutEntry {
  image?: string
  layers?: Record<string, Partial<LayerConfig>>
}

export interface StageLayoutsConfig {
  field: string
  by: Record<string, StageLayoutEntry>
}

export interface StageConfig {
  image?: string
  ratio?: number
  area?: StageArea
  print_box?: PrintBox
  variants?: Record<string, string>
  layouts?: StageLayoutsConfig
}

export interface FontConfig {
  key: string
  family: string
  url?: string
}

export interface WhenCondition {
  field: string
  min?: number
  max?: number
  equals?: string | number
}

export interface FieldOption {
  label: string
  value?: string
  image?: string
  thumb?: string
}

export interface BaseField {
  id: string
  label: string
  required?: boolean
  hint?: string
  placeholder?: string
  when?: WhenCondition
  layer?: LayerConfig
}

export interface TextField extends BaseField {
  type: "text"
  max?: number
  default?: string
}

export interface ChoiceField extends BaseField {
  type: "choice"
  display?: "pill" | "swatch" | "image"
  preselect?: boolean
  options: FieldOption[]
}

export interface ListField extends BaseField {
  type: "list"
  preselect?: boolean
  options: FieldOption[]
}

export interface CountField extends BaseField {
  type: "count"
  min?: number
  max?: number
  default?: number
}

export interface PhotoField extends BaseField {
  type: "photo"
  minPx?: number
  cutout?: boolean
  later?: boolean
  allowLowResolution?: boolean
  tips?: string[]
}

export type PersonaliserField =
  | TextField
  | ChoiceField
  | ListField
  | CountField
  | PhotoField

export interface PersonaliserConfig {
  title?: string
  version?: number
  templateHandle?: string
  templateVersion?: number
  review?: boolean
  stage?: StageConfig
  fonts?: FontConfig[]
  fields: PersonaliserField[]
}

export interface PersonaliserOverridePatch {
  title?: string
  version?: number
  review?: boolean
  stage?: Partial<StageConfig>
  fonts?: FontConfig[]
  fields?: Record<string, Partial<PersonaliserField> | null>
  add?: PersonaliserField[]
}

export interface PersonaliserOverrides extends PersonaliserOverridePatch {
  byTemplate?: Record<string, PersonaliserOverridePatch>
}

export interface PhotoDataValue {
  id: string
  zoom?: number
  x?: number
  y?: number
  cut?: boolean
}

export type SerializedFieldValue =
  | string
  | number
  | [number, string]
  | PhotoDataValue

export type PersonaliserData = Record<string, SerializedFieldValue>

export interface PersonaliserChangeDetail {
  valid: boolean
  data: PersonaliserData
  fingerprint: string
  missing?: string[]
}

export interface PersonaliserValidationResult {
  valid: boolean
  errors: Record<string, string>
  missing: string[]
  normalizedData: PersonaliserData
}

export interface AnswerSummaryItem {
  fieldId: string
  label: string
  value: string
}

export interface PhotoUploadResult {
  id: string
  url: string
  width: number
  height: number
  mime_type?: string
}

export type PhotoUploadHandler = (file: File) => Promise<PhotoUploadResult>
