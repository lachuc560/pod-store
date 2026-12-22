export type SupplierMode = "dry-run" | "manual" | "live"

export type FulfilRequestStatus =
  | "scheduled"
  | "held_for_review"
  | "pending"
  | "submitting"
  | "submit_unknown"
  | "submitted"
  | "exported"
  | "in_production"
  | "shipped"
  | "delivered"
  | "failed"
  | "cancelled"

export type FulfilOrderStatus =
  | "new"
  | "scheduled"
  | "held_for_review"
  | "in_production"
  | "partially_shipped"
  | "shipped"
  | "partially_delivered"
  | "delivered"
  | "needs_attention"
  | "cancel_requested"
  | "cancellation_needs_attention"
  | "cancelled"

export interface FulfilShippingAddress {
  first_name: string
  last_name: string
  address_1: string
  address_2?: string | null
  city: string
  province?: string | null
  postal_code: string
  country_code: string
  phone?: string | null
}

export interface FulfilQuoteLine {
  line_item_id: string
  supplier_sku: string
  quantity: number
  ship_from_country: string
  destination_country: string
  unit_cost_minor: number
  currency: string
  production_days_min: number
  production_days_max: number
}

export interface FulfilQuoteResult {
  supplier_code: string
  currency: string
  total_cost_minor: number
  estimated_production_days_min: number
  estimated_production_days_max: number
  lines: Array<{
    line_item_id: string
    supplier_sku: string
    unit_cost_minor: number
    line_cost_minor: number
  }>
}

export interface FulfilSubmitLine {
  line_item_id: string
  title: string
  variant_title: string | null
  template_handle: string
  variant_key: string
  supplier_sku: string
  quantity: number
  unit_price_minor: number
  unit_cost_minor: number
  currency: string
  print_file_key?: string | null
  print_file_url: string | null
  print_file_local_path: string | null
  print_width_px: number | null
  print_height_px: number | null
  photo_signed_urls: Record<string, string>
  personalisation_answers: Array<{ label: string; value: string }>
}

export interface FulfilSubmitRequest {
  request_id: string
  generation?: number
  idempotency_key: string
  order_id: string
  order_number: string
  supplier_code: string
  ship_from_country: string
  customer_email: string
  shipping_address: FulfilShippingAddress
  lines: FulfilSubmitLine[]
  created_at: string
  is_fixture_order?: boolean
}

export interface FulfilSubmitResult {
  reference: string
  status: FulfilRequestStatus
  dry_run: boolean
  payload: Record<string, unknown>
  payload_log_path?: string | null
  manual_export_csv_path?: string | null
  manual_bundle_dir?: string | null
  submitted_at: string
}

export interface FulfilStatusContext {
  order_id?: string
  order_number?: string | null
  idempotency_key?: string | null
  supplier_code?: string
  submitted_at?: string | Date | null
  current_status?: FulfilRequestStatus
  tracking_carrier?: string | null
  tracking_number?: string | null
  tracking_url?: string | null
  nowMs?: number
  env?: Record<string, string | undefined>
}

export interface FulfilShipment {
  carrier: string | null
  tracking_number: string
  tracking_url: string | null
  status?: FulfilRequestStatus | null
  shipped_at?: string | null
  delivered_at?: string | null
}

export interface FulfilStatusResult {
  reference: string
  status: FulfilRequestStatus
  tracking_carrier?: string | null
  tracking_number?: string | null
  tracking_url?: string | null
  shipped_at?: string | null
  delivered_at?: string | null
  shipments?: FulfilShipment[]
  raw?: Record<string, unknown>
}

export interface FulfilCancelResult {
  reference: string
  cancelled: boolean
  reason?: string
}

export type FulfilIdempotencyLookupResult =
  | {
      outcome: "found"
      reference: string
      status: FulfilRequestStatus
      raw?: Record<string, unknown>
    }
  | { outcome: "not_found" }
  | { outcome: "unsupported"; reason?: string }

export interface FulfilAdapterCapabilities {
  key: string
  label: string
  supports_api: boolean
  supports_quote: boolean
  supports_status_poll: boolean
  supports_cancel: boolean
  supports_manual_export: boolean
  supports_idempotency_lookup: boolean
  lookupIsAuthoritative: boolean
  is_dry_run: boolean
  required_env_vars: string[]
}

export interface FulfilAdapter {
  readonly key: string
  capabilities(): FulfilAdapterCapabilities
  quote(lines: FulfilQuoteLine[]): Promise<FulfilQuoteResult>
  submit(request: FulfilSubmitRequest): Promise<FulfilSubmitResult>
  status(reference: string, context?: FulfilStatusContext): Promise<FulfilStatusResult>
  cancel(reference: string, context?: FulfilStatusContext): Promise<FulfilCancelResult>
  findByIdempotencyKey?(
    idempotencyKey: string,
    context?: FulfilStatusContext
  ): Promise<FulfilIdempotencyLookupResult>
}
