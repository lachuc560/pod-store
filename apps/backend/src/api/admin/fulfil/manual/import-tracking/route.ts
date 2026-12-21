import { errorMessage } from "../../../../../lib/error-message"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { FULFIL_MODULE } from "../../../../../modules/fulfil"
import {
  parseManualTrackingImportCsv,
  type ManualTrackingImportRow,
} from "../../../../../modules/fulfil/adapters/manual"
import type FulfilModuleService from "../../../../../modules/fulfil/service"
import { canTransitionRequest } from "../../../../../modules/fulfil/state-machine"
import type { FulfilRequestStatus } from "../../../../../modules/fulfil/adapters/types"
import {
  recomputeFulfilOrderStatus,
  sendShippedEmailForRequest,
  transitionRequestStatus,
} from "../../../../../modules/fulfil/workflow"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { KnexLike } from "../../../../../modules/fulfil/service"

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = (req.body || {}) as {
    csv?: unknown
    rows?: ManualTrackingImportRow[]
  }

  let rows: ManualTrackingImportRow[] = []
  if (typeof body.csv === "string" && body.csv.trim()) {
    try {
      rows = parseManualTrackingImportCsv(body.csv)
    } catch (err) {
      res.status(400).json({
        error: `Could not parse tracking CSV: ${errorMessage(err)}`,
      })
      return
    }
  } else if (Array.isArray(body.rows)) {
    rows = body.rows
  } else {
    res.status(400).json({ error: "Provide either csv string or rows array." })
    return
  }

  const fulfilService = req.scope.resolve(FULFIL_MODULE) as FulfilModuleService
  const allRequests = await fulfilService.listAllRequests({})
  const allStates = await fulfilService.listAllOrderStates({})
  const orderIdByNumber = new Map<string, string>()
  for (const s of allStates) {
    if (s.order_number) orderIdByNumber.set(String(s.order_number).replace(/^#/, ""), s.order_id)
  }

  let updated = 0
  let emailsSent = 0
  const unmatched: Array<{ row: ManualTrackingImportRow; reason: string }> = []
  const touchedOrders = new Set<string>()

  for (const row of rows) {
    if (!row.tracking_number) {
      unmatched.push({ row, reason: "Missing tracking_number" })
      continue
    }

    let match =
      (row.request_id ? allRequests.find((r) => r.id === row.request_id) : undefined) ||
      (row.reference ? allRequests.find((r) => r.supplier_reference === row.reference) : undefined)

    if (!match && row.order_number) {
      const cleanNum = String(row.order_number).replace(/^#/, "")
      const orderId = orderIdByNumber.get(cleanNum) || row.order_number
      match = allRequests.find(
        (r) =>
          r.order_id === orderId &&
          r.status !== "cancelled" &&
          (!row.supplier_code || r.supplier_code === row.supplier_code)
      )
    }

    if (!match) {
      unmatched.push({ row, reason: "No matching fulfillment request found" })
      continue
    }

    const fromStatus = match.status as FulfilRequestStatus
    if (!canTransitionRequest(fromStatus, "shipped")) {
      unmatched.push({
        row,
        reason: `Request ${match.id} cannot transition from ${fromStatus} to shipped`,
      })
      continue
    }

    let pg: KnexLike | null = null
    try {
      const resolvedPg = req.scope.resolve(ContainerRegistrationKeys.PG_CONNECTION) as unknown as KnexLike
      if (resolvedPg && typeof resolvedPg.raw === "function") pg = resolvedPg
    } catch {
      pg = null
    }

    await transitionRequestStatus(
      fulfilService,
      match,
      "shipped",
      {
        tracking_carrier: row.carrier || match.tracking_carrier || "Manual Carrier",
        tracking_number: row.tracking_number,
        tracking_url: row.tracking_url ?? match.tracking_url,
        shipped_at: match.shipped_at || new Date(),
      },
      {
        actor: "admin",
        action: "manual_tracking_import",
        reason: `Imported tracking ${row.tracking_number} (${row.carrier || "Manual Carrier"})`,
      },
      { pg }
    )
    updated += 1
    touchedOrders.add(match.order_id)

    if (!match.shipped_email_sent_at) {
      const sent = await sendShippedEmailForRequest(req.scope, match.id)
      if (sent) emailsSent += 1
    }
  }

  for (const orderId of touchedOrders) {
    await recomputeFulfilOrderStatus(req.scope, orderId)
  }

  res.status(200).json({
    imported: updated,
    shipped_emails_sent: emailsSent,
    unmatched,
  })
}
