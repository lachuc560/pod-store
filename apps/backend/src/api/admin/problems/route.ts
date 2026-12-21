import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { adminSql, queryPage, sqlRows } from "../../../lib/admin-request"
import {
  FAILED_NOTIFICATION_WHERE,
  ORDER_PAID_LATERAL,
  UNCAPTURED_WHERE,
} from "../../../modules/analytics/attention"
import { RESENDABLE_TEMPLATES } from "./emails/retry/route"

/** Each tab is one SELECT; counts and pages are taken from it, so they can never disagree. */
const TAB_SQL = {
  payments: `select p."id", o."id" as order_id, o."display_id", o."email", p."amount", upper(p."currency_code") as currency,
      p."created_at", p."provider_id" like 'pp_manual-test%' as is_test
    from "order" o
    join "order_payment_collection" l on l."order_id" = o."id" and l."deleted_at" is null
    join "payment" p on p."payment_collection_id" = l."payment_collection_id"
    where ${UNCAPTURED_WHERE}`,
  refunds: `select o."id", o."id" as order_id, o."display_id", o."email", paid.captured - paid.refunded as amount,
      upper(o."currency_code") as currency, coalesce(o."canceled_at", o."updated_at") as created_at, false as is_test
    from "order" o join ${ORDER_PAID_LATERAL} paid on true
    where o."deleted_at" is null and o."status" = 'canceled' and paid.captured > paid.refunded`,
  tasks: `select t."id", t."order_id", o."display_id", o."email", t."task", t."attempts", t."last_error", t."updated_at" as created_at
    from "post_order_task" t left join "order" o on o."id" = t."order_id"
    where t."deleted_at" is null and t."status" = 'failed'`,
  emails: `select e."id", 'outbox' as source,
      case when e."payload_json"->>'kind' like 'review_invite%' then 'review-invite' else 'order-shipped' end as template,
      e."customer_email" as email, e."order_id", o."display_id", e."status", e."attempts", e."last_error",
      true as can_resend, e."updated_at" as created_at
    from "fulfil_email_outbox" e left join "order" o on o."id" = e."order_id"
    where e."deleted_at" is null and e."status" in ('failed', 'needs_attention')
    union all
    select n."id", 'notification', n."template", n."to", o."id", o."display_id", 'failed', 1, null,
      n."template" in (${RESENDABLE_TEMPLATES.map((t) => `'${t}'`).join(", ")}), n."created_at"
    from "notification" n left join "order" o on o."id" = n."data"->>'order_id'
    where ${FAILED_NOTIFICATION_WHERE}`,
} as const

type ProblemTab = keyof typeof TAB_SQL
const TABS = Object.keys(TAB_SQL) as ProblemTab[]

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const requested = String(req.query?.tab || "")
  const tab = (TABS as string[]).includes(requested) ? (requested as ProblemTab) : "payments"
  const { page, limit, offset } = queryPage(req.query, { limit: 25, max: 100 })
  const db = adminSql(req)

  const [countRows, items] = await Promise.all([
    sqlRows<Record<string, string>>(
      db,
      `select ${TABS.map((t) => `(select count(*) from (${TAB_SQL[t]}) x) as "${t}"`).join(", ")}`
    ),
    sqlRows<Record<string, unknown>>(
      db,
      `select * from (${TAB_SQL[tab]}) x order by created_at ${tab === "payments" ? "asc" : "desc"}, id limit ? offset ?`,
      [limit, offset]
    ),
  ])
  const counts = Object.fromEntries(TABS.map((t) => [t, Number(countRows[0]?.[t] ?? 0)]))
  res.status(200).json({ tab, counts, items, total: counts[tab], page, limit })
}
