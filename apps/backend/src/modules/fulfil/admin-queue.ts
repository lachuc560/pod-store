import {
  ATTENTION_ORDER_STATUSES,
  ORDER_PAID_LATERAL,
  PAID_NOT_SENT_WHERE,
  SUPPLIER_STALLED_WHERE,
} from "../analytics/attention"
import type { AdminSql } from "../../lib/admin-request"
import { likePattern, sqlRows } from "../../lib/admin-request"

const inList = (values: readonly string[]) => values.map((v) => `'${v}'`).join(", ")

/** Queue tabs as SQL conditions on the `queue` rows built below. */
const TAB_SQL = {
  all: "true",
  needs_attention: `status in (${inList(ATTENTION_ORDER_STATUSES)})`,
  not_sent: "not_sent",
  new: "status in ('new', 'scheduled')",
  in_production: "status = 'in_production'",
  shipped: "status in ('partially_shipped', 'shipped', 'partially_delivered', 'delivered')",
  cancelled: "status = 'cancelled'",
  cancelled_active: "cancelled_active",
  stalled: "stalled",
} as const

export type QueueTab = keyof typeof TAB_SQL
export const QUEUE_TABS = Object.keys(TAB_SQL) as QueueTab[]

export function parseQueueTab(value: unknown): QueueTab {
  const tab = typeof value === "string" ? value.trim().toLowerCase() : ""
  return (QUEUE_TABS as string[]).includes(tab) ? (tab as QueueTab) : "all"
}

const QUEUE = `queue as (
  select
    coalesce(s."order_id", o."id") as order_id,
    coalesce(o."display_id"::text, s."order_number", s."order_id") as order_number,
    coalesce(s."customer_email", o."email") as customer_email,
    s."destination_country" as destination_country,
    coalesce(s."status", 'new') as status,
    s."id" is not null as has_record,
    s."attention_reason" as attention_reason,
    coalesce(s."manual_review", false) as manual_review,
    upper(coalesce(s."currency", o."currency_code", 'usd')) as currency,
    coalesce(s."revenue_minor", round(paid.captured * 100))::bigint as revenue_minor,
    s."margin_minor" as margin_minor,
    coalesce(s."cost_is_estimate", true) as cost_is_estimate,
    s."scheduled_submit_after" as scheduled_submit_after,
    coalesce(o."created_at", s."created_at") as created_at,
    coalesce(o."status" = 'canceled', false) as order_cancelled,
    paid.refunded > 0 as refunded,
    coalesce(reqs.suppliers, '{}') as suppliers,
    coalesce(${PAID_NOT_SENT_WHERE}, false) as not_sent,
    coalesce(o."status" = 'canceled' and reqs.active, false) as cancelled_active,
    coalesce(reqs.stalled, false) as stalled
  from (select * from "order" where "deleted_at" is null and not "is_draft_order") o
  full join (select * from "fulfil_order_state" where "deleted_at" is null) s on s."order_id" = o."id"
  left join ${ORDER_PAID_LATERAL} paid on true
  left join lateral (
    select array_agg(distinct q."supplier_code") as suppliers,
           bool_or(q."status" in ('submitting', 'submit_unknown', 'submitted', 'exported', 'in_production')) as active,
           bool_or(${SUPPLIER_STALLED_WHERE}) as stalled
    from "fulfil_request" q
    where q."order_id" = coalesce(s."order_id", o."id") and q."deleted_at" is null and q."status" <> 'cancelled'
  ) reqs on true
),
visible as (select * from queue where has_record or not_sent)`

export interface QueueFilter {
  tab: QueueTab
  supplier?: string
  search?: string
  manualReviewOnly?: boolean
  limit: number
  offset: number
}

export async function loadFulfilmentQueue(db: AdminSql, filter: QueueFilter) {
  const where: string[] = ["true"]
  const params: unknown[] = []
  if (filter.supplier) {
    where.push("? = any(suppliers)")
    params.push(filter.supplier)
  }
  if (filter.manualReviewOnly) where.push("manual_review")
  if (filter.search) {
    where.push("(order_number ilike ? or customer_email ilike ? or order_id = ?)")
    params.push(
      likePattern(filter.search.replace(/^#/, "")),
      likePattern(filter.search),
      filter.search
    )
  }
  const base = where.join(" and ")

  const [countRows, orders] = await Promise.all([
    sqlRows<Record<string, string>>(
      db,
      `with ${QUEUE}
       select ${QUEUE_TABS.map((t) => `count(*) filter (where ${TAB_SQL[t]}) as "${t}"`).join(", ")}
       from visible where ${base}`,
      params
    ),
    sqlRows<Record<string, unknown>>(
      db,
      `with ${QUEUE}
       select * from visible where ${base} and ${TAB_SQL[filter.tab]}
       order by created_at desc nulls last, order_id desc limit ? offset ?`,
      [...params, filter.limit, filter.offset]
    ),
  ])
  const counts = Object.fromEntries(
    QUEUE_TABS.map((t) => [t, Number(countRows[0]?.[t] ?? 0)])
  ) as Record<QueueTab, number>

  return {
    counts,
    total: counts[filter.tab],
    orders: orders.map((o) => ({
      ...o,
      revenue_minor: Number(o.revenue_minor ?? 0),
      margin_minor: o.margin_minor === null ? null : Number(o.margin_minor),
    })),
  }
}
