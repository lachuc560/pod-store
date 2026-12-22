#!/usr/bin/env node
/**
 * Queries PostgreSQL read-only for unresolved operational problems (uncaptured payments,
 * unrefunded canceled orders, failed post-order tasks, failed emails, and orders needing
 * attention or stalled at a supplier) and posts a summary alert to ALERT_WEBHOOK_URL when any count > 0.
 *
 * Exits 1, and says so on the same webhook, when the check itself cannot run.
 *
 * In production run it inside the worker container (see docs/DEPLOY.md section 8).
 *
 * Usage:
 *   node scripts/check-problems-alert.mjs [--dry-run] [--fail-on-problems] [--uncaptured-min 10]
 */
import { loadBackendEnvDefaults, withPgClient } from "../tools/demo/lib.mjs"

const dryRun = process.argv.includes("--dry-run")
const failOnProblems = process.argv.includes("--fail-on-problems")
const minIdx = process.argv.indexOf("--uncaptured-min")
const uncapturedMinutes =
  minIdx !== -1 && process.argv[minIdx + 1] ? Math.max(1, Number(process.argv[minIdx + 1])) : 10

async function collectProblemCounts(databaseUrl) {
  return withPgClient(databaseUrl, async (client) => {
    // A failed query must fail the run: counting it as 0 would report a broken shop as healthy.
    const q = async (sql, params = []) => Number((await client.query(sql, params)).rows[0].c)

    const uncapturedPayments = await q(
      `select count(*)::int as c
         from "payment" p
         join "order_payment_collection" opc
           on opc."payment_collection_id" = p."payment_collection_id" and opc."deleted_at" is null
         join "order" o on o."id" = opc."order_id" and o."deleted_at" is null
        where p."deleted_at" is null
          and p."captured_at" is null
          and p."canceled_at" is null
          and o."canceled_at" is null
          and o."status" <> 'canceled'
          and p."created_at" < now() - ($1::int * interval '1 minute')`,
      [uncapturedMinutes]
    )

    // Same rule as ORDER_PAID_LATERAL in apps/backend/src/modules/analytics/attention.ts
    const unrefundedCanceled = await q(
      `select count(distinct o."id")::int as c
         from "order" o
         join "order_payment_collection" opc
           on opc."order_id" = o."id" and opc."deleted_at" is null
         join "payment" p
           on p."payment_collection_id" = opc."payment_collection_id" and p."deleted_at" is null
        where o."deleted_at" is null
          and o."status" = 'canceled'
          and coalesce((
            select sum(r."amount") from "refund" r
             where r."payment_id" = p."id" and r."deleted_at" is null
               and (r."status" = 'succeeded'
                 or (r."status" = 'pending' and r."updated_at" > now() - interval '15 minutes'))
          ), 0) < coalesce((
            select sum(c."amount") from "capture" c
             where c."payment_id" = p."id" and c."deleted_at" is null
          ), 0)`
    )

    const failedTasks = await q(
      `select count(*)::int as c
         from "post_order_task"
        where "deleted_at" is null and "status" = 'failed'`
    )

    const failedOutboxEmails = await q(
      `select count(*)::int as c
         from "fulfil_email_outbox"
        where "deleted_at" is null and "status" in ('failed', 'needs_attention')`
    )

    const ordersNeedingAttention = await q(
      `select count(*)::int as c
         from "fulfil_order_state"
        where "deleted_at" is null and "status" = 'needs_attention'`
    )

    // Same rule as SUPPLIER_STALLED_WHERE in apps/backend/src/modules/analytics/attention.ts
    const stalledAtSupplier = await q(
      `select count(distinct q."order_id")::int as c
         from "fulfil_request" q
        where q."deleted_at" is null and not q."is_dry_run" and (
          (q."status" = 'submitted' and coalesce(q."submitted_at", q."created_at") < now() - interval '4 days')
          or (q."status" = 'in_production' and coalesce(q."submitted_at", q."created_at") < now() - interval '14 days'))`
    )

    const counts = {
      uncaptured_payments: uncapturedPayments,
      unrefunded_canceled_orders: unrefundedCanceled,
      failed_post_order_tasks: failedTasks,
      failed_emails: failedOutboxEmails,
      orders_needs_attention: ordersNeedingAttention,
      orders_stalled_at_supplier: stalledAtSupplier,
    }
    const total = Object.values(counts).reduce((a, b) => a + b, 0)
    return { counts, total }
  })
}

async function main() {
  const env = loadBackendEnvDefaults(process.env)
  const dbUrl = (env.DATABASE_URL || "").trim()
  if (!dbUrl) {
    throw new Error("DATABASE_URL is required (set in env or apps/backend/.env).")
  }

  const { counts, total } = await collectProblemCounts(dbUrl)
  const summary = {
    timestamp: new Date().toISOString(),
    total_problems: total,
    counts,
  }
  console.log(JSON.stringify(summary))

  const webhookUrl = (env.ALERT_WEBHOOK_URL || "").trim()
  if (!dryRun && total > 0 && webhookUrl) {
    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: `[POD Store Alert] ${total} operational problem(s): uncaptured=${counts.uncaptured_payments}, unrefunded=${counts.unrefunded_canceled_orders}, failed_tasks=${counts.failed_post_order_tasks}, failed_emails=${counts.failed_emails}, needs_attention=${counts.orders_needs_attention}, stalled_at_supplier=${counts.orders_stalled_at_supplier}`,
        severity: "warn",
        ...summary,
      }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) {
      throw new Error(`ALERT_WEBHOOK_URL returned HTTP ${res.status}`)
    }
  }

  if (failOnProblems && total > 0) {
    process.exit(2)
  }
}

main().catch(async (err) => {
  const reason = err instanceof Error ? err.message : String(err)
  console.error(`PROBLEMS_ALERT_ERROR: ${reason}`)
  const webhookUrl = (loadBackendEnvDefaults(process.env).ALERT_WEBHOOK_URL || "").trim()
  if (!dryRun && webhookUrl) {
    // No error text: it can name the database host or user.
    await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "[POD Store Alert] The problem check could not run, so orders are NOT being watched. See the worker log.",
        severity: "error",
      }),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => {})
  }
  process.exit(1)
})
