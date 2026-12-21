import { MedusaService } from "@medusajs/framework/utils"
import { randomBytes } from "node:crypto"
import type { FulfilRequestStatus } from "./adapters/types"
import FulfilAuditLog from "./models/fulfil-audit-log"
import FulfilEmailOutbox from "./models/fulfil-email-outbox"
import FulfilOrderLine from "./models/fulfil-order-line"
import FulfilOrderState from "./models/fulfil-order-state"
import FulfilRequest from "./models/fulfil-request"
import FulfilReroute from "./models/fulfil-reroute"
import FulfilSetting from "./models/fulfil-setting"
import { isLineReviewApprovedForCurrentPrint } from "./state-machine"

const PAGE_SIZE = 200

const BaseFulfilService = MedusaService({
  FulfilOrderState,
  FulfilOrderLine,
  FulfilRequest,
  FulfilReroute,
  FulfilEmailOutbox,
  FulfilAuditLog,
  FulfilSetting,
})

type FulfilOrderStateRow = Awaited<
  ReturnType<InstanceType<typeof BaseFulfilService>["listFulfilOrderStates"]>
>[number]
type FulfilOrderLineRow = Awaited<
  ReturnType<InstanceType<typeof BaseFulfilService>["listFulfilOrderLines"]>
>[number]
type FulfilRequestRow = Awaited<
  ReturnType<InstanceType<typeof BaseFulfilService>["listFulfilRequests"]>
>[number]
type FulfilRerouteRow = Awaited<
  ReturnType<InstanceType<typeof BaseFulfilService>["listFulfilReroutes"]>
>[number]
type FulfilEmailOutboxRow = Awaited<
  ReturnType<InstanceType<typeof BaseFulfilService>["listFulfilEmailOutboxes"]>
>[number]
type FulfilAuditLogRow = Awaited<
  ReturnType<InstanceType<typeof BaseFulfilService>["listFulfilAuditLogs"]>
>[number]

export interface KnexLike {
  raw(sql: string, bindings?: unknown[]): Promise<{ rows?: Array<Record<string, unknown>> }>
}

export interface SupplierPauseLookup {
  listAllPodSuppliers(): Promise<
    Array<{ code: string; active: boolean; submissions_paused?: boolean | null }>
  >
}

export interface AtomicRequestTransitionParams {
  requestId: string
  orderId: string
  expectedFromStatuses: FulfilRequestStatus[]
  toStatus: FulfilRequestStatus
  expectedClaimToken?: string | null
  updates?: Record<string, unknown>
  incrementAttemptCount?: boolean
  requireOrderNotCancelling?: boolean
  requireAllReviewLinesApproved?: boolean
  requireNotPaused?: {
    env?: Record<string, string | undefined>
    podService?: SupplierPauseLookup | null
  }
  audit: {
    actor: string
    action: string
    reason: string
    supplierReference?: string | null
    generation?: number | null
    affectedLines?: string[] | null
    metadata?: Record<string, unknown> | null
  }
  pg?: KnexLike | null
  now?: Date
}

export interface AtomicRequestTransitionResult {
  transitioned: boolean
  fromStatus?: string | null
  conflictReason?: string
}

const ALLOWED_REQUEST_UPDATE_COLUMNS = new Set([
  "claim_token",
  "claimed_at",
  "effective_adapter_key",
  "mode",
  "is_dry_run",
  "supplier_reference",
  "payload_json",
  "payload_log_path",
  "manual_export_csv_path",
  "manual_bundle_dir",
  "exported_at",
  "upload_confirmed_by",
  "upload_confirmed_at",
  "review_approved_by",
  "review_approved_at",
  "links_reissued_at",
  "tracking_carrier",
  "tracking_number",
  "tracking_url",
  "shipped_at",
  "delivered_at",
  "shipped_email_sent_at",
  "last_polled_at",
  "error_message",
  "submitted_at",
])

const JSONB_REQUEST_COLUMNS = new Set(["payload_json"])

const inProcessClaimLocks = new Set<string>()

/**
 * Fail-closed parser for FULFIL_SUBMISSIONS env switch (F23).
 * - In production (NODE_ENV=production): ONLY "active" allows submissions; unset or any other value is "paused".
 * - Outside production: "paused" pauses, empty/unset or "active" allows, any unparsable value fails closed to "paused".
 */
export function isEnvFulfilSubmissionsPaused(
  env: Record<string, string | undefined> = process.env
): { paused: boolean; effective: "paused" | "active"; reason: string | null } {
  const raw = env.FULFIL_SUBMISSIONS
  const normalized = typeof raw === "string" ? raw.trim().toLowerCase() : ""
  const isProd = String(env.NODE_ENV || "").trim().toLowerCase() === "production"

  if (normalized === "active") {
    return { paused: false, effective: "active", reason: null }
  }
  if (normalized === "paused") {
    return {
      paused: true,
      effective: "paused",
      reason: "FULFIL_SUBMISSIONS=paused environment switch is active",
    }
  }
  if (!normalized) {
    if (isProd) {
      return {
        paused: true,
        effective: "paused",
        reason: "FULFIL_SUBMISSIONS unset in production (fails closed to paused)",
      }
    }
    return { paused: false, effective: "active", reason: null }
  }
  return {
    paused: true,
    effective: "paused",
    reason: `FULFIL_SUBMISSIONS has unparsable value "${normalized}" (fails closed to paused)`,
  }
}

class FulfilModuleService extends BaseFulfilService {
  async listAllOrderStates(
    filters: Record<string, unknown> = {}
  ): Promise<FulfilOrderStateRow[]> {
    const out: FulfilOrderStateRow[] = []
    let skip = 0
    while (true) {
      const batch = await this.listFulfilOrderStates(filters, { skip, take: PAGE_SIZE })
      out.push(...batch)
      if (batch.length < PAGE_SIZE) break
      skip += PAGE_SIZE
    }
    return out
  }

  async listAllOrderLines(
    filters: Record<string, unknown> = {}
  ): Promise<FulfilOrderLineRow[]> {
    const out: FulfilOrderLineRow[] = []
    let skip = 0
    while (true) {
      const batch = await this.listFulfilOrderLines(filters, { skip, take: PAGE_SIZE })
      out.push(...batch)
      if (batch.length < PAGE_SIZE) break
      skip += PAGE_SIZE
    }
    return out
  }

  async listAllRequests(
    filters: Record<string, unknown> = {}
  ): Promise<FulfilRequestRow[]> {
    const out: FulfilRequestRow[] = []
    let skip = 0
    while (true) {
      const batch = await this.listFulfilRequests(filters, { skip, take: PAGE_SIZE })
      out.push(...batch)
      if (batch.length < PAGE_SIZE) break
      skip += PAGE_SIZE
    }
    return out
  }

  async listAllReroutes(
    filters: Record<string, unknown> = {}
  ): Promise<FulfilRerouteRow[]> {
    const out: FulfilRerouteRow[] = []
    let skip = 0
    while (true) {
      const batch = await this.listFulfilReroutes(filters, { skip, take: PAGE_SIZE })
      out.push(...batch)
      if (batch.length < PAGE_SIZE) break
      skip += PAGE_SIZE
    }
    return out
  }

  async listAllEmailOutbox(
    filters: Record<string, unknown> = {}
  ): Promise<FulfilEmailOutboxRow[]> {
    const out: FulfilEmailOutboxRow[] = []
    let skip = 0
    while (true) {
      const batch = await this.listFulfilEmailOutboxes(filters, { skip, take: PAGE_SIZE })
      out.push(...batch)
      if (batch.length < PAGE_SIZE) break
      skip += PAGE_SIZE
    }
    return out
  }

  async listAllAuditLogs(
    filters: Record<string, unknown> = {}
  ): Promise<FulfilAuditLogRow[]> {
    const out: FulfilAuditLogRow[] = []
    let skip = 0
    while (true) {
      const batch = await this.listFulfilAuditLogs(filters, { skip, take: PAGE_SIZE })
      out.push(...batch)
      if (batch.length < PAGE_SIZE) break
      skip += PAGE_SIZE
    }
    return out
  }

  /**
   * F4 / F10 / F15: The ONE canonical function for EVERY `fulfil_request.status` change.
   * Performs a database Compare-And-Set on `expectedFromStatuses` (and optional `expectedClaimToken`),
   * enforces pause / cancel / review-approval guards inside the same transaction when requested,
   * and writes the `fulfil_audit_log` row atomically in the same transaction.
   */
  async transitionRequestStatusAtomic(
    params: AtomicRequestTransitionParams
  ): Promise<AtomicRequestTransitionResult> {
    const now = params.now ?? new Date()
    const nowIso = now.toISOString()
    const expected = [...new Set(params.expectedFromStatuses)]
    if (expected.length === 0) {
      return { transitioned: false, conflictReason: "No expectedFromStatuses provided" }
    }

    if (params.requireNotPaused) {
      const envCheck = isEnvFulfilSubmissionsPaused(params.requireNotPaused.env ?? process.env)
      if (envCheck.paused) {
        return { transitioned: false, conflictReason: envCheck.reason || "global_env_paused" }
      }
    }

    const pg = params.pg
    if (pg && typeof pg.raw === "function") {
      const setClauses: string[] = [`"status" = ?`, `"updated_at" = ?`]
      const setBindings: unknown[] = [params.toStatus, nowIso]

      if (params.incrementAttemptCount) {
        setClauses.push(`"attempt_count" = COALESCE("attempt_count", 0) + 1`)
      }

      const rawUpdates = params.updates || {}
      for (const [col, val] of Object.entries(rawUpdates)) {
        if (col === "id" || col === "status") continue
        if (!ALLOWED_REQUEST_UPDATE_COLUMNS.has(col)) {
          throw new Error(`Disallowed fulfil_request column in atomic transition: "${col}"`)
        }
        if (JSONB_REQUEST_COLUMNS.has(col)) {
          setClauses.push(`"${col}" = ?::jsonb`)
          setBindings.push(val === null || val === undefined ? null : JSON.stringify(val))
        } else {
          setClauses.push(`"${col}" = ?`)
          setBindings.push(val instanceof Date ? val.toISOString() : val ?? null)
        }
      }

      const statusPlaceholders = expected.map(() => "?").join(", ")
      const whereClauses: string[] = [
        `"fulfil_request"."id" = old_row."id"`,
        `"fulfil_request"."deleted_at" IS NULL`,
        `"fulfil_request"."status" IN (${statusPlaceholders})`,
      ]
      const whereBindings: unknown[] = [...expected]

      if (params.expectedClaimToken) {
        whereClauses.push(`"fulfil_request"."claim_token" = ?`)
        whereBindings.push(params.expectedClaimToken)
      }

      if (params.requireOrderNotCancelling) {
        whereClauses.push(
          `NOT EXISTS (
            SELECT 1 FROM "fulfil_order_state" s
            WHERE s."order_id" = "fulfil_request"."order_id"
              AND s."deleted_at" IS NULL
              AND s."status" IN ('cancel_requested', 'cancelled')
          )`
        )
      }

      if (params.requireAllReviewLinesApproved) {
        whereClauses.push(
          `NOT EXISTS (
            SELECT 1 FROM "fulfil_order_line" l
            WHERE l."request_id" = "fulfil_request"."id"
              AND l."deleted_at" IS NULL
              AND l."cancelled" = false
              AND l."manual_review" = true
              AND (
                l."review_approved_at" IS NULL
                OR (l."print_file_key" IS NOT NULL AND l."review_approved_print_file_key" IS DISTINCT FROM l."print_file_key")
                OR (l."print_spec_hash" IS NOT NULL AND l."review_approved_print_spec_hash" IS DISTINCT FROM l."print_spec_hash")
              )
          )`
        )
      }

      if (params.requireNotPaused) {
        whereClauses.push(
          `NOT EXISTS (
            SELECT 1 FROM "fulfil_setting" fs
            WHERE fs."key" = 'submissions_paused'
              AND fs."deleted_at" IS NULL
              AND LOWER(fs."value") <> 'active'
          )`
        )
        whereClauses.push(
          `NOT EXISTS (
            SELECT 1 FROM "pod_supplier" ps
            WHERE ps."code" = "fulfil_request"."supplier_code"
              AND ps."deleted_at" IS NULL
              AND (ps."submissions_paused" = true OR ps."active" = false)
          )`
        )
      }

      const auditId = `flaud_${randomBytes(12).toString("hex")}`
      const auditBindings: unknown[] = [
        auditId,
        params.audit.action || "state_change",
        params.audit.actor,
        params.toStatus,
        params.audit.reason,
        params.audit.supplierReference ?? null,
        params.audit.generation ?? null,
        params.audit.affectedLines ? JSON.stringify(params.audit.affectedLines) : null,
        params.audit.metadata ? JSON.stringify(params.audit.metadata) : null,
        nowIso,
        nowIso,
      ]

      const sql = `
        WITH old_row AS (
          SELECT "id", "status" AS "old_status"
          FROM "fulfil_request"
          WHERE "id" = ? AND "deleted_at" IS NULL
          FOR UPDATE
        ),
        updated AS (
          UPDATE "fulfil_request"
          SET ${setClauses.join(", ")}
          FROM old_row
          WHERE ${whereClauses.join(" AND ")}
          RETURNING "fulfil_request"."id", "fulfil_request"."order_id", old_row."old_status",
                    "fulfil_request"."supplier_reference", "fulfil_request"."generation"
        ),
        inserted_audit AS (
          INSERT INTO "fulfil_audit_log" (
            "id", "order_id", "request_id", "action", "actor",
            "from_state", "to_state", "reason", "supplier_reference",
            "generation", "affected_lines", "metadata", "created_at", "updated_at"
          )
          SELECT ?, u."order_id", u."id", ?, ?, u."old_status", ?, ?,
                 COALESCE(?, u."supplier_reference"), COALESCE(?, u."generation"),
                 ?::jsonb, ?::jsonb, ?, ?
          FROM updated u
          RETURNING "id"
        )
        SELECT u."id", u."old_status" FROM updated u
      `

      const res = await pg.raw(sql, [
        params.requestId,
        ...setBindings,
        ...whereBindings,
        ...auditBindings,
      ])
      const row = res?.rows?.[0]
      if (!row) {
        const cur = await pg.raw(
          `SELECT "status" FROM "fulfil_request" WHERE "id" = ? AND "deleted_at" IS NULL`,
          [params.requestId]
        )
        const actualStatus = cur?.rows?.[0]?.status ? String(cur.rows[0].status) : null
        return {
          transitioned: false,
          fromStatus: actualStatus,
          conflictReason: actualStatus
            ? `CAS guard blocked transition from "${actualStatus}" to "${params.toStatus}"`
            : "Request not found",
        }
      }
      return {
        transitioned: true,
        fromStatus: String(row.old_status),
      }
    }

    // Fallback atomic-in-process CAS + audit when pg handle is not injected (unit tests)
    const lockKey = `req:${params.requestId}`
    if (inProcessClaimLocks.has(lockKey)) {
      return { transitioned: false, conflictReason: "Concurrent transition lock held" }
    }
    inProcessClaimLocks.add(lockKey)
    try {
      const reqs = await this.listFulfilRequests({ id: params.requestId }, { take: 1 })
      const req = reqs[0]
      if (!req) {
        return { transitioned: false, fromStatus: null, conflictReason: "Request not found" }
      }
      if (!expected.includes(req.status as FulfilRequestStatus)) {
        return {
          transitioned: false,
          fromStatus: req.status,
          conflictReason: `Expected [${expected.join(", ")}] but found "${req.status}"`,
        }
      }
      if (params.expectedClaimToken && req.claim_token !== params.expectedClaimToken) {
        return {
          transitioned: false,
          fromStatus: req.status,
          conflictReason: "Claim token mismatch",
        }
      }
      if (params.requireOrderNotCancelling) {
        const states = await this.listFulfilOrderStates({ order_id: req.order_id }, { take: 1 })
        const st = states[0]
        if (st && (st.status === "cancel_requested" || st.status === "cancelled")) {
          return {
            transitioned: false,
            fromStatus: req.status,
            conflictReason: `Order is in "${st.status}"`,
          }
        }
      }
      if (params.requireAllReviewLinesApproved) {
        const reqLines = await this.listAllOrderLines({ request_id: req.id })
        const unapproved = reqLines.some(
          (l) => !l.cancelled && !isLineReviewApprovedForCurrentPrint(l)
        )
        if (unapproved) {
          return {
            transitioned: false,
            fromStatus: req.status,
            conflictReason: "Unapproved manual review line for current print file",
          }
        }
      }
      if (params.requireNotPaused) {
        const settings = await this.listFulfilSettings({ key: "submissions_paused" }, { take: 1 })
        if (settings[0] && String(settings[0].value || "").toLowerCase() !== "active") {
          return {
            transitioned: false,
            fromStatus: req.status,
            conflictReason: settings[0].reason || "Global submissions paused in DB",
          }
        }
        if (params.requireNotPaused.podService) {
          const suppliers = await params.requireNotPaused.podService.listAllPodSuppliers()
          const sup = suppliers.find((s) => s.code === req.supplier_code)
          if (sup && (sup.submissions_paused || !sup.active)) {
            return {
              transitioned: false,
              fromStatus: req.status,
              conflictReason: `Supplier "${req.supplier_code}" is paused or inactive`,
            }
          }
        }
      }

      const prevStatus = req.status
      const cleanUpdates: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(params.updates || {})) {
        if (k === "id" || k === "status") continue
        cleanUpdates[k] = v
      }
      if (params.incrementAttemptCount) {
        cleanUpdates.attempt_count = Number(req.attempt_count || 0) + 1
      }

      await this.updateFulfilRequests({
        id: params.requestId,
        status: params.toStatus,
        ...cleanUpdates,
      })

      if (typeof this.createFulfilAuditLogs === "function") {
        await this.createFulfilAuditLogs({
          order_id: req.order_id,
          request_id: req.id,
          action: params.audit.action || "state_change",
          actor: params.audit.actor,
          from_state: prevStatus,
          to_state: params.toStatus,
          reason: params.audit.reason,
          supplier_reference:
            params.audit.supplierReference ??
            (cleanUpdates.supplier_reference as string | null | undefined) ??
            req.supplier_reference ??
            null,
          generation: params.audit.generation ?? Number(req.generation || 1),
          affected_lines: (params.audit.affectedLines ?? null) as unknown as Record<
            string,
            unknown
          > | null,
          metadata: params.audit.metadata ?? null,
        })
      }

      return { transitioned: true, fromStatus: prevStatus }
    } finally {
      inProcessClaimLocks.delete(lockKey)
    }
  }

  /**
   * Atomic compare-and-set claim: moves a request from `allowedFromStatuses` (default `["pending"]`)
   * to `"submitting"` only if:
   * - order is NOT in `"cancel_requested"` or `"cancelled"`
   * - global pause & per-supplier pause are NOT active (F15)
   * - every line needing manual review is approved for the current print file (F10)
   * Delegates to `transitionRequestStatusAtomic` so the audit row is written in the same transaction (F4).
   */
  async claimRequestForSubmission(
    requestId: string,
    claimToken: string,
    now: Date = new Date(),
    allowedFromStatuses: string[] = ["pending"],
    pg?: KnexLike | null,
    options?: {
      orderId?: string
      actor?: string
      affectedLines?: string[]
      env?: Record<string, string | undefined>
      podService?: SupplierPauseLookup | null
    }
  ): Promise<boolean> {
    let orderId = options?.orderId || ""
    if (!orderId) {
      const reqs = await this.listFulfilRequests({ id: requestId }, { take: 1 })
      orderId = reqs[0]?.order_id || ""
    }
    const res = await this.transitionRequestStatusAtomic({
      requestId,
      orderId,
      expectedFromStatuses: allowedFromStatuses as FulfilRequestStatus[],
      toStatus: "submitting",
      updates: {
        claim_token: claimToken,
        claimed_at: now,
      },
      incrementAttemptCount: true,
      requireOrderNotCancelling: true,
      requireAllReviewLinesApproved: true,
      requireNotPaused: {
        env: options?.env ?? process.env,
        podService: options?.podService ?? null,
      },
      audit: {
        actor: options?.actor || "workflow",
        action: "state_change",
        reason: `Claimed submission (token=${claimToken})`,
        affectedLines: options?.affectedLines ?? null,
      },
      pg,
      now,
    })
    return res.transitioned
  }

  /**
   * Atomic compare-and-set claim for shopper/admin cancellation:
   * Sets `fulfil_order_state.status = 'cancel_requested'` ONLY if no active request for that order
   * is beyond `pending` / `scheduled` / `held_for_review` (when `requirePreSubmit` is true).
   */
  async claimOrderForCancel(
    orderId: string,
    actor: string,
    reason: string,
    now: Date = new Date(),
    options?: { requirePreSubmit?: boolean; pg?: KnexLike | null }
  ): Promise<{ claimed: boolean; reason?: string }> {
    const requirePreSubmit = options?.requirePreSubmit !== false
    const pg = options?.pg

    if (pg && typeof pg.raw === "function") {
      const preSubmitClause = requirePreSubmit
        ? `AND NOT EXISTS (
             SELECT 1 FROM "fulfil_request" r
             WHERE r."order_id" = "fulfil_order_state"."order_id"
               AND r."deleted_at" IS NULL
               AND r."status" NOT IN ('pending', 'scheduled', 'held_for_review', 'cancelled', 'failed')
           )`
        : ""
      const res = await pg.raw(
        `UPDATE "fulfil_order_state"
         SET "status" = 'cancel_requested',
             "cancel_requested_at" = ?,
             "cancel_requested_by" = ?,
             "cancel_reason" = ?,
             "updated_at" = ?
         WHERE "order_id" = ?
           AND "deleted_at" IS NULL
           AND "status" NOT IN ('cancelled', 'delivered', 'shipped', 'partially_delivered')
           ${preSubmitClause}
         RETURNING "id"`,
        [now.toISOString(), actor, reason, now.toISOString(), orderId]
      )
      if (res?.rows && res.rows.length > 0) {
        return { claimed: true }
      }
      return { claimed: false, reason: "Order has already progressed past the cancellation point." }
    }

    const lockKey = `ord_cancel:${orderId}`
    if (inProcessClaimLocks.has(lockKey)) {
      return { claimed: false, reason: "Concurrent cancellation in progress." }
    }
    inProcessClaimLocks.add(lockKey)
    try {
      const states = await this.listFulfilOrderStates({ order_id: orderId }, { take: 1 })
      const st = states[0]
      if (!st) return { claimed: false, reason: "Order state not found." }
      if (
        st.status === "cancelled" ||
        st.status === "delivered" ||
        st.status === "shipped" ||
        st.status === "partially_delivered"
      ) {
        return { claimed: false, reason: `Order cannot be canceled in state ${st.status}.` }
      }
      if (requirePreSubmit) {
        const reqs = await this.listAllRequests({ order_id: orderId })
        const beyondPending = reqs.some(
          (r) =>
            !["pending", "scheduled", "held_for_review", "cancelled", "failed"].includes(r.status)
        )
        if (beyondPending) {
          return {
            claimed: false,
            reason: "Order has already entered supplier submission or production.",
          }
        }
      }
      await this.updateFulfilOrderStates({
        id: st.id,
        status: "cancel_requested",
        cancel_requested_at: now,
        cancel_requested_by: actor,
        cancel_reason: reason,
      })
      return { claimed: true }
    } finally {
      inProcessClaimLocks.delete(lockKey)
    }
  }

  /**
   * F26: Atomic claim for an email outbox row (`pending` -> `sending`) with claim_token & claimed_at.
   */
  async claimEmailOutboxRow(
    outboxId: string,
    now: Date = new Date(),
    pg?: KnexLike | null,
    claimToken?: string
  ): Promise<boolean> {
    const token = claimToken || `mclm_${randomBytes(10).toString("hex")}`
    if (pg && typeof pg.raw === "function") {
      const res = await pg.raw(
        `UPDATE "fulfil_email_outbox"
         SET "status" = 'sending',
             "claim_token" = ?,
             "claimed_at" = ?,
             "updated_at" = ?
         WHERE "id" = ?
           AND "deleted_at" IS NULL
           AND "status" = 'pending'
           AND ("next_attempt_at" IS NULL OR "next_attempt_at" <= ?)
         RETURNING "id"`,
        [token, now.toISOString(), now.toISOString(), outboxId, now.toISOString()]
      )
      return Boolean(res?.rows && res.rows.length > 0)
    }

    const lockKey = `mail:${outboxId}`
    if (inProcessClaimLocks.has(lockKey)) return false
    inProcessClaimLocks.add(lockKey)
    try {
      const rows = await this.listFulfilEmailOutboxes({ id: outboxId }, { take: 1 })
      const row = rows[0]
      if (!row || row.status !== "pending") return false
      if (row.next_attempt_at && new Date(row.next_attempt_at).getTime() > now.getTime()) {
        return false
      }
      await this.updateFulfilEmailOutboxes({
        id: outboxId,
        status: "sending",
        claim_token: token,
        claimed_at: now,
      })
      return true
    } finally {
      inProcessClaimLocks.delete(lockKey)
    }
  }
}

export default FulfilModuleService
