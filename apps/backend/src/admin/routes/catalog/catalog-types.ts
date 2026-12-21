export interface CatalogFacets {
  recipient: string[]
  occasion: string[]
  interest: string[]
  style: string[]
}

export const EMPTY_FACETS: CatalogFacets = {
  recipient: [],
  occasion: [],
  interest: [],
  style: [],
}

export interface PrintBox {
  x: number
  y: number
  w: number
  h: number
}

export function resolvePreviewUrl(raw: string): string {
  const trimmed = String(raw || "").trim()
  if (!trimmed) return ""
  if (trimmed.startsWith("/") || /^https?:\/\//i.test(trimmed)) return trimmed
  return `/${trimmed}`
}

export interface CatalogTemplate {
  id: string
  handle: string
  version: number
  name: string
  product_type: string
  category_path: string
  base_price: number | null
  print_requirement: {
    widthPx: number
    heightPx: number
    dpi: number
    aspectRatio: number
  } | null
  us_supply_count: number
}

export interface CatalogLinkedProduct {
  id: string
  handle: string
  status: string
  template_handle: string
}

export interface CatalogDesignItem {
  id: string
  uid: string
  title: string
  pitch: string
  status: "draft" | "ready"
  source: "repo_seed" | "admin" | "bulk_import"
  demo: boolean
  print_mode: "art-and-text" | "text-only"
  art_image_paths: string[]
  print_art: Record<string, string> | null
  tags: {
    recipient?: string[]
    occasion?: string[]
    interest?: string[]
    style?: string[]
  } | null
  overrides?: Record<string, unknown> | null
  sample_values?: Record<string, unknown> | null
  price_override: number | null
  compare_at_price_override: number | null
  external_ref: string | null
  template_handles: string[]
  products: CatalogLinkedProduct[]
  publishability: {
    publishable: boolean
    blockers: string[]
  }
}

export interface BulkImportRow {
  row_number: number
  uid: string
  title: string
  ok: boolean
  errors: string[]
  warnings: string[]
}

export interface BulkImportResponse {
  dry_run: boolean
  total: number
  valid_count?: number
  error_count?: number
  created?: number
  updated?: number
  skipped?: number
  rows: BulkImportRow[]
}
