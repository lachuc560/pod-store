import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import {
  cleanupDeliveredOrderUploads,
  DELIVERED_UPLOAD_RETENTION_DAYS,
} from "../../lib/delivered-upload-retention"
import type { KnexQueryLike } from "../../lib/upload-attachments"

interface PgPoolLike {
  query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>
  end(): Promise<void>
}

const requireFromHere = createRequire(__filename)
const { Pool } = requireFromHere("pg") as {
  Pool: new (opts: { connectionString: string }) => PgPoolLike
}

const PG_URL =
  process.env.DATABASE_URL ||
  "postgres://podstore:podstore_dev@127.0.0.1:55433/podstore"

function toDollarSql(sql: string): string {
  let idx = 0
  return sql.replace(/\?/g, () => `$${++idx}`)
}

function createPgWrapper(pool: PgPoolLike): KnexQueryLike {
  return {
    async raw(sql: string, bindings: unknown[] = []) {
      const res = await pool.query(toDollarSql(sql), bindings)
      return { rows: res.rows }
    },
  }
}

describe("cleanupDeliveredOrderUploads (7.6 — 90-day post-delivery retention)", () => {
  const pool = new Pool({ connectionString: PG_URL })
  const db = createPgWrapper(pool)
  const suffix = randomUUID().replace(/-/g, "").slice(0, 10)
  const orderIds: string[] = []
  const uploadIds: string[] = []
  const stateIds: string[] = []
  const requestIds: string[] = []
  const auditIds: string[] = []
  const lineIds: string[] = []
  const privateRoot = mkdtempSync(join(tmpdir(), "pod-retention-"))

  const nowMs = new Date("2026-12-23T12:00:00Z").getTime()
  const dayMs = 24 * 60 * 60 * 1000

  async function seedOrderCase(opts: {
    tag: string
    orderStatus: string
    cancelledDaysAgo?: number
    manualReview?: boolean
    attentionReason?: string | null
    requests: Array<{ status: string; deliveredDaysAgo?: number | null }>
    uploadStatus?: "ready" | "attached" | "deleting"
    uploadPurpose?: string
    uploadUpdatedDaysAgo?: number
    disputeAudit?: boolean
  }) {
    const orderId = `ord_ret_${suffix}_${opts.tag}`
    const stateId = `flord_ret_${suffix}_${opts.tag}`
    const uploadId = `podupl_ret_${suffix}_${opts.tag}`
    const storageKey = `pod-upload-ret-${suffix}-${opts.tag}.png`
    orderIds.push(orderId)
    stateIds.push(stateId)
    uploadIds.push(uploadId)

    await db.raw(
      `insert into "fulfil_order_state"
         ("id", "order_id", "order_number", "status", "attention_reason", "manual_review", "currency", "revenue_minor", "cost_minor", "cost_is_estimate", "cancelled_at", "created_at", "updated_at")
       values (?, ?, ?, ?, ?, ?, 'USD', 3995, 1400, false, ?, now(), now())`,
      [
        stateId,
        orderId,
        opts.tag,
        opts.orderStatus,
        opts.attentionReason ?? null,
        Boolean(opts.manualReview),
        typeof opts.cancelledDaysAgo === "number" ? new Date(nowMs - opts.cancelledDaysAgo * dayMs) : null,
      ]
    )

    const lineId = `flline_ret_${suffix}_${opts.tag}`
    const printKey = `print-ret-${suffix}-${opts.tag}.png`
    lineIds.push(lineId)
    await db.raw(
      `insert into "fulfil_order_line" ("id", "order_id", "order_line_item_id", "product_title", "print_file_key")
       values (?, ?, ?, 'Photo mug', ?)`,
      [lineId, orderId, `li_ret_${suffix}_${opts.tag}`, printKey]
    )

    for (let i = 0; i < opts.requests.length; i += 1) {
      const r = opts.requests[i]
      const reqId = `flreq_ret_${suffix}_${opts.tag}_${i}`
      requestIds.push(reqId)
      const deliveredAt =
        typeof r.deliveredDaysAgo === "number" ? new Date(nowMs - r.deliveredDaysAgo * dayMs) : null
      await db.raw(
        `insert into "fulfil_request"
           ("id", "order_id", "supplier_code", "adapter_key", "effective_adapter_key", "mode", "ship_from_country", "generation", "idempotency_key", "status", "is_dry_run", "attempt_count", "delivered_at", "created_at", "updated_at")
         values (?, ?, 'merchize', 'merchize', 'merchize', 'dry-run', 'US', ?, ?, ?, true, 1, ?, now(), now())`,
        [reqId, orderId, i + 1, `idem_${reqId}`, r.status, deliveredAt]
      )
    }

    if (opts.disputeAudit) {
      const auditId = `flaud_ret_${suffix}_${opts.tag}`
      auditIds.push(auditId)
      await db.raw(
        `insert into "fulfil_audit_log"
           ("id", "order_id", "action", "actor", "reason", "created_at", "updated_at")
         values (?, ?, 'payment_alert_dispute', 'webhook:stripe', 'Stripe charge.dispute.created', now(), now())`,
        [auditId, orderId]
      )
    }

    const updatedAt =
      typeof opts.uploadUpdatedDaysAgo === "number"
        ? new Date(nowMs - opts.uploadUpdatedDaysAgo * dayMs)
        : new Date(nowMs)
    await db.raw(
      `insert into "pod_upload"
         ("id", "storage_key", "byte_size", "width", "height", "content_type", "owner_token", "status", "purpose", "attached_order_id", "attached_entity_type", "attached_entity_id", "created_at", "updated_at")
       values (?, ?, 1024, 800, 800, 'image/png', ?, ?, ?, ?, 'order', ?, now(), ?)`,
      [
        uploadId,
        storageKey,
        `tok_${suffix}`,
        opts.uploadStatus ?? "attached",
        opts.uploadPurpose ?? "personalisation",
        orderId,
        orderId,
        updatedAt,
      ]
    )

    return { orderId, uploadId, storageKey, lineId, printKey }
  }

  async function cleanupTestRows() {
    if (uploadIds.length > 0) {
      await db.raw(`delete from "pod_upload" where "id" = any(?)`, [uploadIds])
    }
    if (auditIds.length > 0) {
      await db.raw(`delete from "fulfil_audit_log" where "id" = any(?)`, [auditIds])
    }
    if (requestIds.length > 0) {
      await db.raw(`delete from "fulfil_request" where "id" = any(?)`, [requestIds])
    }
    if (lineIds.length > 0) {
      await db.raw(`delete from "fulfil_order_line" where "id" = any(?)`, [lineIds])
    }
    if (stateIds.length > 0) {
      await db.raw(`delete from "fulfil_order_state" where "id" = any(?)`, [stateIds])
    }
  }

  beforeAll(async () => {
    await db.raw("select 1")
    vi.stubEnv("PRIVATE_DATA_ROOT", privateRoot)
  })

  afterAll(async () => {
    try {
      await cleanupTestRows()
    } finally {
      vi.unstubAllEnvs()
      rmSync(privateRoot, { recursive: true, force: true })
      await pool.end()
    }
  })

  it("deletes uploads 90+ days after clean delivery, skips recent/open/disputed/attention orders, and is idempotent", async () => {
    expect(DELIVERED_UPLOAD_RETENTION_DAYS).toBe(90)

    const oldClean = await seedOrderCase({
      tag: "old_clean_91d",
      orderStatus: "delivered",
      requests: [{ status: "delivered", deliveredDaysAgo: 91 }],
    })
    const staleDeleting = await seedOrderCase({
      tag: "stale_del_95d",
      orderStatus: "delivered",
      requests: [{ status: "delivered", deliveredDaysAgo: 95 }],
      uploadStatus: "deleting",
      uploadUpdatedDaysAgo: 1,
    })
    const recent89d = await seedOrderCase({
      tag: "recent_89d",
      orderStatus: "delivered",
      requests: [{ status: "delivered", deliveredDaysAgo: 89 }],
    })
    const notDelivered = await seedOrderCase({
      tag: "shipped_120d",
      orderStatus: "shipped",
      requests: [{ status: "shipped", deliveredDaysAgo: null }],
    })
    const splitParcelOpen = await seedOrderCase({
      tag: "split_open",
      orderStatus: "delivered",
      requests: [
        { status: "delivered", deliveredDaysAgo: 100 },
        { status: "shipped", deliveredDaysAgo: null },
      ],
    })
    const needsAttention = await seedOrderCase({
      tag: "needs_attn",
      orderStatus: "needs_attention",
      manualReview: true,
      attentionReason: "[refund] Stripe charge.refunded",
      requests: [{ status: "delivered", deliveredDaysAgo: 95 }],
    })
    const disputed = await seedOrderCase({
      tag: "disputed",
      orderStatus: "delivered",
      requests: [{ status: "delivered", deliveredDaysAgo: 95 }],
      disputeAudit: true,
    })
    const cancelledOld = await seedOrderCase({
      tag: "cancelled_91d",
      orderStatus: "cancelled",
      // Canceled while still waiting for the photo check, so the hold was never approved.
      manualReview: true,
      cancelledDaysAgo: 91,
      requests: [{ status: "cancelled" }],
    })
    const cancelledRecent = await seedOrderCase({
      tag: "cancelled_89d",
      orderStatus: "cancelled",
      cancelledDaysAgo: 89,
      requests: [],
    })
    const cancelledDisputed = await seedOrderCase({
      tag: "cancelled_disp",
      orderStatus: "cancelled",
      cancelledDaysAgo: 120,
      requests: [],
      disputeAudit: true,
    })
    const cancelledStillShipping = await seedOrderCase({
      tag: "cancelled_ship",
      orderStatus: "cancelled",
      cancelledDaysAgo: 120,
      requests: [{ status: "shipped" }],
    })
    const reviewPurpose = await seedOrderCase({
      tag: "review_photo",
      orderStatus: "delivered",
      requests: [{ status: "delivered", deliveredDaysAgo: 95 }],
      uploadPurpose: "review",
    })

    // The builder also keeps a copy on the private disk, and a manual order gets one in its bundle.
    const diskCopies = (tag: string) => {
      const lineItemId = `li_ret_${suffix}_${tag}`
      return [
        join(privateRoot, "print", `flprint_1001_${lineItemId}.png`),
        join(privateRoot, "print", `flprint_1001_${lineItemId}_flreq-1_g2.png`),
        join(privateRoot, "manual", `${tag}-bundle`, `${lineItemId}-flprint_1001_${lineItemId}.png`),
      ]
    }
    const oldCopies = diskCopies("old_clean_91d")
    const keptCopies = [
      ...diskCopies("recent_89d"),
      // Same start as the old order's line id, but another line.
      join(privateRoot, "print", `flprint_1001_li_ret_${suffix}_old_clean_91dx.png`),
      join(privateRoot, "manual", "old_clean_91d-bundle", "order.csv"),
    ]
    for (const f of [...oldCopies, ...keptCopies]) {
      mkdirSync(join(f, ".."), { recursive: true })
      writeFileSync(f, "x")
    }
    // A reroute replaced the first print file; only the supplier request still names it.
    const replacedKey = `flprint_1001_first-try-${suffix}.png`
    await db.raw(`update "fulfil_request" set "payload_json" = ? where "order_id" = ?`, [
      JSON.stringify({ lines: [{ print_file_key: replacedKey, print_file_local_path: "/x/flprint_a.png" }] }),
      oldClean.orderId,
    ])

    const deletedKeys: string[] = []
    let storageDown = true
    const container = {
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.PG_CONNECTION) return db
        if (key === Modules.FILE) {
          return {
            async deleteFiles(keys: string[]) {
              for (const k of keys) {
                if (storageDown && k === cancelledOld.printKey) throw new Error("storage is down")
                if (k === staleDeleting.storageKey) {
                  const err = new Error("ENOENT: no such file or directory") as Error & { code?: string }
                  err.code = "ENOENT"
                  throw err
                }
                deletedKeys.push(k)
              }
            },
          }
        }
        if (key === ContainerRegistrationKeys.LOGGER) {
          return { info: () => {} }
        }
        throw new Error(`Unexpected resolve(${key})`)
      },
    }

    const first = await cleanupDeliveredOrderUploads(container as never, { nowMs, batchSize: 1 })
    expect(first).toEqual({ claimed: 3, deleted: 2, failed: 1 })
    expect([...deletedKeys].sort()).toEqual(
      [oldClean.printKey, replacedKey, oldClean.storageKey, staleDeleting.printKey].sort()
    )

    expect(oldCopies.filter((f) => existsSync(f))).toEqual([])
    expect(keptCopies.filter((f) => !existsSync(f))).toEqual([])

    // A print file that could not be deleted keeps its key and is tried again after the lease.
    const printKeyOf = async (c: { lineId: string }) =>
      (await db.raw(`select "print_file_key" from "fulfil_order_line" where "id" = ?`, [c.lineId])).rows![0]
        .print_file_key
    expect(await printKeyOf(cancelledOld)).toBe(cancelledOld.printKey)
    storageDown = false
    const retry = await cleanupDeliveredOrderUploads(container as never, { nowMs: nowMs + 60 * 60 * 1000 })
    expect(retry).toEqual({ claimed: 1, deleted: 1, failed: 0 })
    expect(deletedKeys).toContain(cancelledOld.storageKey)
    for (const c of [oldClean, staleDeleting, cancelledOld]) expect(await printKeyOf(c)).toBeNull()
    for (const c of [recent89d, disputed, reviewPurpose, cancelledRecent]) {
      expect(await printKeyOf(c)).toBe(c.printKey)
    }

    // Re-running is idempotent and leaves everything else intact
    const second = await cleanupDeliveredOrderUploads(container as never, { nowMs })
    expect(second).toEqual({ claimed: 0, deleted: 0, failed: 0 })

    const remainingRes = await db.raw(
      `select "id", "status" from "pod_upload" where "id" = any(?) order by "id"`,
      [uploadIds]
    )
    const remainingIds = new Set((remainingRes.rows || []).map((r) => String(r.id)))

    expect(remainingIds.has(oldClean.uploadId)).toBe(false)
    expect(remainingIds.has(staleDeleting.uploadId)).toBe(false)
    expect(remainingIds.has(cancelledOld.uploadId)).toBe(false)
    expect(remainingIds.has(cancelledRecent.uploadId)).toBe(true)
    expect(remainingIds.has(cancelledDisputed.uploadId)).toBe(true)
    expect(remainingIds.has(cancelledStillShipping.uploadId)).toBe(true)
    expect(remainingIds.has(recent89d.uploadId)).toBe(true)
    expect(remainingIds.has(notDelivered.uploadId)).toBe(true)
    expect(remainingIds.has(splitParcelOpen.uploadId)).toBe(true)
    expect(remainingIds.has(needsAttention.uploadId)).toBe(true)
    expect(remainingIds.has(disputed.uploadId)).toBe(true)
    expect(remainingIds.has(reviewPurpose.uploadId)).toBe(true)
  })
})
