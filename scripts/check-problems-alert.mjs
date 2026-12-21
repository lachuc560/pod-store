#!/usr/bin/env node
/**
 * Queries PostgreSQL read-only for unresolved operational problems (uncaptured payments,
 * unrefunded canceled orders, failed post-order tasks, failed emails, and orders needing
 * attention) and posts a summary alert to ALERT_WEBHOOK_URL when any count > 0.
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
    const q = async (sql, params = []) => {
      try {
        const res = await client.query(sql, params)
        return Number(res.rows?.[0]?.c ?? 0)
      } catch {
        return 0
      }
    }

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

    const unrefundedCanceled = await q(
      `select count(*)::int as c
         from "order" o
         join "order_payment_collection" opc
           on opc."order_id" = o."id" and opc."deleted_at" is null
         join "payment" p
           on p."payment_collection_id" = opc."payment_collection_id" and p."deleted_at" is null
        where o."deleted_at" is null
          and o."status" = 'canceled'
          and p."captured_at" is not null
          and coalesce((
            select sum(r."amount") from "refund" r
             where r."payment_id" = p."id" and r."deleted_at" is null
          ), 0) < p."amount"`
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

    const counts = {
      uncaptured_payments: uncapturedPayments,
      unrefunded_canceled_orders: unrefundedCanceled,
      failed_post_order_tasks: failedTasks,
      failed_emails: failedOutboxEmails,
      orders_needs_attention: ordersNeedingAttention,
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
        text: `[POD Store Alert] ${total} operational problem(s): uncaptured=${counts.uncaptured_payments}, unrefunded=${counts.unrefunded_canceled_orders}, failed_tasks=${counts.failed_post_order_tasks}, failed_emails=${counts.failed_emails}, needs_attention=${counts.orders_needs_attention}`,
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

main().catch((err) => {
  console.error(`PROBLEMS_ALERT_ERROR: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
