import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  buildPreviewSvgString,
  formatAnswersSummary,
  type PersonaliserConfig,
  type PersonaliserData,
} from "@pod-store/personalizer"
import { adminPreviewSvg } from "../../../../../lib/admin-image-url"
import { FULFIL_MODULE } from "../../../../../modules/fulfil"
import {
  extractPrintAreaFromSnapshot,
  loadTemplateFontBundle,
  resolveRepoDataDir,
} from "../../../../../modules/fulfil/print-builder"
import type FulfilModuleService from "../../../../../modules/fulfil/service"
import { buildSignedPrintAssetUrl } from "../../../../../modules/fulfil/signed-assets"
import { formatRequestSubmissionLabel } from "../../../../../modules/fulfil/state-machine"
import { readCommerceOrderSettlement } from "../../../../../modules/fulfil/workflow"
import { POD_MODULE } from "../../../../../modules/pod"
import type PodModuleService from "../../../../../modules/pod/service"

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const orderId = String(req.params?.id || "").trim()
  if (!orderId) {
    res.status(400).json({ error: "Order id is required." })
    return
  }

  const fulfilService = req.scope.resolve(FULFIL_MODULE) as FulfilModuleService
  const podService = req.scope.resolve(POD_MODULE) as PodModuleService

  const [states, settlement] = await Promise.all([
    fulfilService.listFulfilOrderStates({ order_id: orderId }, { take: 1 }),
    readCommerceOrderSettlement(req.scope, orderId),
  ])
  const state = states[0]
  const commerce = settlement
    ? {
        order_cancelled: settlement.orderCancelled,
        blocked_reason: settlement.blockedReason,
        currency: settlement.currency,
        captured: settlement.captured,
        refunded: settlement.refunded,
        refund_due: settlement.refundsDue.reduce((sum, p) => sum + p.amount, 0),
        uncaptured_payments: settlement.voidsDue.length,
      }
    : null
  if (!state) {
    if (!settlement) {
      res.status(404).json({ error: "Order not found." })
      return
    }
    // The order exists but was never handed to fulfilment (usually: payment not captured yet).
    res.status(200).json({ order: null, commerce })
    return
  }

  const [lines, requests, auditLogs, allSources, suppliers] = await Promise.all([
    fulfilService.listAllOrderLines({ order_id: orderId }),
    fulfilService.listAllRequests({ order_id: orderId }),
    fulfilService.listAllAuditLogs({ order_id: orderId }),
    podService.listAllSupplySourcesForTemplates(),
    podService.listAllPodSuppliers(),
  ])

  const destCountry = (state.destination_country || "US").toUpperCase()
  const dataDir = resolveRepoDataDir()

  const lineDetails = await Promise.all(
    lines.map(async (line) => {
      let previewSvg: string | null = null
      let answers: Array<{ label: string; value: string }> = []

      if (line.snapshot_id) {
        const snaps = await podService.listPersonalisationSnapshots(
          { id: line.snapshot_id },
          { take: 1 }
        )
        const snap = snaps[0]
        if (snap) {
          const cfg = snap.resolved_config as unknown as PersonaliserConfig
          const ans = (snap.canonical_answers || {}) as PersonaliserData
          answers = formatAnswersSummary(cfg, ans)
          try {
            const fontBundle = loadTemplateFontBundle(cfg, dataDir)
            const printArea = extractPrintAreaFromSnapshot({
              id: snap.id,
              template_handle: snap.template_handle,
              template_version: snap.template_version,
              resolved_config: snap.resolved_config as Record<string, unknown>,
              canonical_answers: snap.canonical_answers as Record<string, unknown>,
            })
            previewSvg = buildPreviewSvgString(cfg, ans, {
              printArea,
              fontMeasurers: fontBundle.measurers,
              idPrefix: `adm-${line.id}`,
              // The operator must see the customer's photo; adminPreviewSvg signs this link.
              photoUrlResolver: (id) => `/api/uploads/${encodeURIComponent(id)}`,
            })
          } catch {
            previewSvg = null
          }
        }
      }

      const printDownload = line.print_file_key
        ? buildSignedPrintAssetUrl(line.print_file_key)
        : null

      // Eligible alternative suppliers for re-route
      const eligibleSuppliers = [
        ...new Set(
          allSources
            .filter(
              (s) =>
                s.active &&
                s.supplier_active !== false &&
                s.template_handle === line.template_handle &&
                s.variant_key === line.variant_key &&
                s.destination_countries.some((c) => c.toUpperCase() === destCountry)
            )
            .map((s) => s.supplier_code)
        ),
      ]

      return {
        id: line.id,
        order_line_item_id: line.order_line_item_id,
        product_title: line.product_title,
        variant_title: line.variant_title,
        template_handle: line.template_handle,
        variant_key: line.variant_key,
        quantity: Number(line.quantity || 1),
        unit_price_minor: Number(line.unit_price_minor || 0),
        line_revenue_minor: Number(line.line_revenue_minor || 0),
        snapshot_id: line.snapshot_id,
        supplier_code: line.supplier_code,
        supplier_sku: line.supplier_sku,
        ship_from_country: line.ship_from_country,
        cost_minor: line.cost_minor !== null ? Number(line.cost_minor) : null,
        cost_currency: line.cost_currency,
        cost_is_placeholder: Boolean(line.cost_is_placeholder),
        routing_rule_matched: line.routing_rule_matched,
        routing_reason: line.routing_reason,
        print_file_download_url: printDownload?.url || null,
        print_file_expires_at: printDownload?.expiresAt || null,
        print_width_px: line.print_width_px,
        print_height_px: line.print_height_px,
        manual_review: Boolean(line.manual_review),
        manual_review_reasons: Array.isArray(line.manual_review_reasons)
          ? line.manual_review_reasons
          : [],
        review_approved_by: line.review_approved_by ?? null,
        review_approved_at: line.review_approved_at ?? null,
        supply_source_id: line.supply_source_id ?? null,
        routing_rules_version: line.routing_rules_version ?? null,
        routed_at: line.routed_at ?? null,
        print_mode: line.print_mode || "art-and-text",
        print_art_path: line.print_art_path ?? null,
        request_id: line.request_id,
        preview_svg: previewSvg ? adminPreviewSvg(previewSvg) : null,
        answers,
        eligible_suppliers: eligibleSuppliers,
      }
    })
  )

  const supplierNames = new Map(suppliers.map((s) => [s.code, s.name]))
  const requestDetails = requests.map((r) => ({
    id: r.id,
    supplier_code: r.supplier_code,
    supplier_name: supplierNames.get(r.supplier_code) || r.supplier_code,
    adapter_key: r.adapter_key,
    effective_adapter_key: r.effective_adapter_key,
    mode: r.mode || "dry-run",
    generation: Number(r.generation || 1),
    ship_from_country: r.ship_from_country,
    status: r.status,
    submission_label: formatRequestSubmissionLabel(r),
    supplier_reference: r.supplier_reference,
    is_dry_run: Boolean(r.is_dry_run),
    payload_json: r.payload_json,
    payload_log_path: r.payload_log_path,
    has_manual_export: Boolean(r.manual_export_csv_path),
    manual_export_url: r.manual_export_csv_path
      ? `/admin/fulfil/requests/${encodeURIComponent(r.id)}/export`
      : null,
    exported_at: r.exported_at ?? null,
    upload_confirmed_by: r.upload_confirmed_by ?? null,
    upload_confirmed_at: r.upload_confirmed_at ?? null,
    review_approved_by: r.review_approved_by ?? null,
    review_approved_at: r.review_approved_at ?? null,
    links_reissued_at: r.links_reissued_at ?? null,
    tracking_carrier: r.tracking_carrier,
    tracking_number: r.tracking_number,
    tracking_url: r.tracking_url,
    shipped_at: r.shipped_at,
    delivered_at: r.delivered_at,
    shipped_email_sent_at: r.shipped_email_sent_at,
    error_message: r.error_message,
    attempt_count: Number(r.attempt_count || 0),
    submitted_at: r.submitted_at,
  }))

  const auditHistory = [...auditLogs]
    .sort((a, b) => {
      const ta = a.created_at ? new Date(a.created_at).getTime() : 0
      const tb = b.created_at ? new Date(b.created_at).getTime() : 0
      return tb - ta
    })
    .map((a) => ({
      id: a.id,
      request_id: a.request_id,
      action: a.action,
      actor: a.actor,
      from_state: a.from_state,
      to_state: a.to_state,
      reason: a.reason,
      supplier_reference: a.supplier_reference,
      generation: a.generation,
      affected_lines: Array.isArray(a.affected_lines) ? a.affected_lines : [],
      created_at: a.created_at,
    }))

  const revenueMinor = Number(state.revenue_minor || 0)
  const costMinor = Number(state.cost_minor || 0)
  const marginMinor =
    state.margin_minor !== null && state.margin_minor !== undefined
      ? Number(state.margin_minor)
      : null
  const marginPct =
    marginMinor !== null && revenueMinor > 0
      ? Number(((marginMinor / revenueMinor) * 100).toFixed(1))
      : null

  res.status(200).json({
    commerce,
    order: {
      id: state.id,
      order_id: state.order_id,
      order_number: state.order_number || state.order_id,
      customer_email: state.customer_email,
      destination_country: state.destination_country,
      status: state.status,
      attention_reason: state.attention_reason,
      manual_review: Boolean(state.manual_review),
      manual_review_reasons: Array.isArray(state.manual_review_reasons)
        ? state.manual_review_reasons
        : [],
      review_approved_by: state.review_approved_by ?? null,
      review_approved_at: state.review_approved_at ?? null,
      scheduled_submit_after: state.scheduled_submit_after ?? null,
      currency: state.currency || "USD",
      financials: {
        revenue_minor: revenueMinor,
        cost_minor: costMinor,
        cost_currency: state.cost_currency ?? null,
        margin_minor: marginMinor,
        margin_pct: marginPct,
        margin_unavailable_reason: state.margin_unavailable_reason ?? null,
        is_estimate: Boolean(state.cost_is_estimate),
      },
      cancelled_at: state.cancelled_at,
      cancel_reason: state.cancel_reason,
      last_synced_at: state.last_synced_at,
      lines: lineDetails,
      requests: requestDetails,
      audit_history: auditHistory,
    },
  })
}
