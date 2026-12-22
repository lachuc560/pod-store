import type { DashboardSql } from "./dashboard"

/** Supplier request states that prove the order left the shop. */
export const SENT_REQUEST_STATUSES = [
  "submitted",
  "exported",
  "in_production",
  "shipped",
  "delivered",
] as const

export const ATTENTION_ORDER_STATUSES = [
  "needs_attention",
  "held_for_review",
  "cancel_requested",
  "cancellation_needs_attention",
] as const

const quoted = (values: readonly string[]) => values.map((v) => `'${v}'`).join(", ")

/** Captured minus refunded for one order. Expects the outer query to alias "order" as `o`. */
export const ORDER_PAID_LATERAL = `lateral (
  select coalesce(sum(cap.amount), 0) as captured, coalesce(sum(ref.amount), 0) as refunded
  from "order_payment_collection" l
  join "payment" p on p."payment_collection_id" = l."payment_collection_id" and p."deleted_at" is null
  left join lateral (select sum(c."amount") as amount from "capture" c
    where c."payment_id" = p."id" and c."deleted_at" is null) cap on true
  left join lateral (select sum(r."amount") as amount from "refund" r
    where r."payment_id" = p."id" and r."deleted_at" is null 
      and (r."status" = 'succeeded' or (r."status" = 'pending' and r."updated_at" > now() - interval '15 minutes'))) ref on true
  where l."order_id" = o."id" and l."deleted_at" is null
)`

/**
 * Paid order with nothing sent to a supplier yet. Orders still inside the cancellation
 * window are waiting on purpose and are left out. Aliases: `o` order, `s` fulfil state.
 */
export const PAID_NOT_SENT_WHERE = `o."deleted_at" is null and not o."is_draft_order"
  and o."status" <> 'canceled' and o."canceled_at" is null
  and paid.captured > paid.refunded
  and coalesce(s."status", 'new') not in ('cancelled', 'shipped', 'delivered', 'partially_shipped', 'partially_delivered')
  and not (coalesce(s."status", '') = 'scheduled' and s."scheduled_submit_after" > now())
  and not exists (select 1 from "fulfil_request" q where q."order_id" = o."id" and q."deleted_at" is null
    and q."status" in (${quoted(SENT_REQUEST_STATUSES)}))`

/**
 * Sent to a supplier and then silent: not started after 4 days (an unpaid supplier wallet looks
 * like this), or in production for more than 14. Alias: `q` fulfil request.
 */
export const SUPPLIER_STALLED_WHERE = `q."deleted_at" is null and not q."is_dry_run" and (
  (q."status" = 'submitted' and coalesce(q."submitted_at", q."created_at") < now() - interval '4 days')
  or (q."status" = 'in_production' and coalesce(q."submitted_at", q."created_at") < now() - interval '14 days'))`

/** Authorised money nobody captured or released. Aliases: `o` order, `p` payment. */
export const UNCAPTURED_WHERE = `o."deleted_at" is null and o."status" <> 'canceled' and p."deleted_at" is null
  and p."canceled_at" is null and p."captured_at" is null`

/**
 * One-off emails have no retry queue of their own. Shipping, review and confirmation emails are
 * retried elsewhere, and support replies are retried from their ticket, so they are left out.
 * Alias: `n` notification.
 */
export const FAILED_NOTIFICATION_WHERE = `n."deleted_at" is null and n."channel" = 'email'
  and (n."status" = 'failure' or (n."status" = 'pending' and n."updated_at" < now() - interval '10 minutes'))
  and n."created_at" > now() - interval '14 days'
  and n."template" not in ('order-placed', 'order-shipped', 'review-invite', 'support-reply')
  and n."original_notification_id" is null
  and not exists (select 1 from "notification" again where again."original_notification_id" = n."id"
    and again."status" in ('success', 'pending') and again."deleted_at" is null)`

export interface AttentionItem {
  key: string
  label: string
  detail: string
  count: number
  href: string
  severity: "high" | "medium" | "low"
}

const n = (v: unknown) => Number(v ?? 0) || 0

export async function loadAttention(db: DashboardSql): Promise<AttentionItem[]> {
  const res = await db.raw(
    `select
      (select count(*) from "order" o left join "fulfil_order_state" s on s."order_id" = o."id" and s."deleted_at" is null
        join ${ORDER_PAID_LATERAL} paid on true where ${PAID_NOT_SENT_WHERE}) as paid_not_sent,
      (select count(*) from "fulfil_order_state" where "deleted_at" is null
        and "status" in (${quoted(ATTENTION_ORDER_STATUSES)})) as fulfil_attention,
      (select count(*) from "order" o join ${ORDER_PAID_LATERAL} paid on true
        where o."deleted_at" is null and o."status" = 'canceled' and paid.captured > paid.refunded) as cancelled_not_refunded,
      (select count(distinct o."id") from "order" o join "fulfil_request" q on q."order_id" = o."id" and q."deleted_at" is null
        where o."deleted_at" is null and o."status" = 'canceled'
          and q."status" in ('submitting', 'submit_unknown', 'submitted', 'exported', 'in_production')) as cancelled_in_production,
      (select count(distinct q."order_id") from "fulfil_request" q where ${SUPPLIER_STALLED_WHERE}) as supplier_stalled,
      (select count(distinct o."id") from "order" o
        join "order_payment_collection" l on l."order_id" = o."id" and l."deleted_at" is null
        join "payment" p on p."payment_collection_id" = l."payment_collection_id"
        where ${UNCAPTURED_WHERE}) as uncaptured,
      (select count(distinct o."id") from "order" o
        join "order_payment_collection" l on l."order_id" = o."id" and l."deleted_at" is null
        join "payment_session" ps on ps."payment_collection_id" = l."payment_collection_id" and ps."deleted_at" is null
        where o."deleted_at" is null and o."status" <> 'canceled' and ps."provider_id" like 'pp_paypal%'
          and (ps."status" = 'error' or (ps."status" = 'pending_authorization' and ps."updated_at" < now() - interval '1 day'))
      ) as paypal_not_cleared,
      (select count(*) from "post_order_task" where "deleted_at" is null and "status" = 'failed') as failed_tasks,
      (select count(*) from "fulfil_email_outbox" where "deleted_at" is null and "status" in ('failed', 'needs_attention')) as failed_outbox,
      (select count(*) from "notification" n where ${FAILED_NOTIFICATION_WHERE}) as failed_notifications,
      (select count(*) from "support_ticket" where "deleted_at" is null and "status" = 'new') as new_tickets,
      (select count(distinct r."ticket_id") from "support_ticket_reply" r
        join "support_ticket" t on t."id" = r."ticket_id" and t."deleted_at" is null
        where r."deleted_at" is null and (r."status" in ('failed', 'unknown')
          or (r."status" = 'sending' and r."claimed_at" < now() - interval '2 minutes'))) as failed_replies,
      (select count(*) from "pod_review" where "deleted_at" is null and "status" = 'pending' and not "is_demo") as pending_reviews,
      (select count(*) from "pod_review" where "deleted_at" is null and "status" = 'pending' and "is_demo") as pending_demo_reviews,
      (select count(*) from "pod_supplier" where "deleted_at" is null and "active" and "mode" = 'dry-run') as dry_run_suppliers,
      (select count(*) from "pod_supplier" where "deleted_at" is null and "active" and "supplier_unreachable") as unreachable_suppliers,
      (select count(*) from "pod_supply_source" where "deleted_at" is null and "active" and "placeholder") as placeholder_sources`
  )
  const r = res.rows?.[0] || {}
  const demoReviews = n(r.pending_demo_reviews)
  return [
    {
      key: "cancelled_not_refunded",
      label: "Canceled orders not refunded",
      detail: "The customer paid, the order is canceled, and money is still owed.",
      count: n(r.cancelled_not_refunded),
      href: "/problems?tab=refunds",
      severity: "high",
    },
    {
      key: "cancelled_in_production",
      label: "Canceled orders still in production",
      detail: "The order was canceled in Medusa but the supplier was not told.",
      count: n(r.cancelled_in_production),
      href: "/fulfilment?tab=cancelled_active",
      severity: "high",
    },
    {
      key: "paid_not_sent",
      label: "Paid orders not sent to a supplier",
      detail: "Past the cancellation window with no supplier request.",
      count: n(r.paid_not_sent),
      href: "/fulfilment?tab=not_sent",
      severity: "high",
    },
    {
      key: "fulfil_attention",
      label: "Fulfillment needs attention",
      detail: "Held for review, missing print files, or a cancellation to finish.",
      count: n(r.fulfil_attention),
      href: "/fulfilment?tab=needs_attention",
      severity: "high",
    },
    {
      key: "supplier_stalled",
      label: "Orders stalled at the supplier",
      detail: "Sent, but not started after 4 days or not shipped after 14. Check the supplier wallet first.",
      count: n(r.supplier_stalled),
      href: "/fulfilment?tab=stalled",
      severity: "high",
    },
    {
      key: "uncaptured",
      label: "Payments authorized, not captured",
      detail: "Capture before the hold expires or the money is lost.",
      count: n(r.uncaptured),
      href: "/problems?tab=payments",
      severity: "high",
    },
    {
      key: "paypal_not_cleared",
      label: "PayPal payments not cleared",
      detail: "PayPal declined the payment or is still reviewing it. Check it in PayPal, then cancel the order if it was declined.",
      count: n(r.paypal_not_cleared),
      href: "/orders",
      severity: "high",
    },
    {
      key: "failed_replies",
      label: "Support replies that did not send",
      detail: "The customer has not received your answer.",
      count: n(r.failed_replies),
      href: "/support?failed=1",
      severity: "high",
    },
    {
      key: "new_tickets",
      label: "New support tickets",
      detail: "Waiting for a first reply.",
      count: n(r.new_tickets),
      href: "/support?status=new",
      severity: "medium",
    },
    {
      key: "failed_tasks",
      label: "Failed order tasks",
      detail: "Confirmation emails or photo links that gave up after 10 tries.",
      count: n(r.failed_tasks),
      href: "/problems?tab=tasks",
      severity: "high",
    },
    {
      key: "failed_emails",
      label: "Failed emails",
      detail: "Shipping, review, cancellation, and other emails that did not go out.",
      count: n(r.failed_outbox) + n(r.failed_notifications),
      href: "/problems?tab=emails",
      severity: "medium",
    },
    {
      key: "pending_reviews",
      label: "Reviews to moderate",
      detail: demoReviews > 0 ? `Plus ${demoReviews} demo reviews, not counted.` : "Not visible to shoppers until approved.",
      count: n(r.pending_reviews),
      href: "/reviews",
      severity: "low",
    },
    {
      key: "unreachable_suppliers",
      label: "Suppliers not responding",
      detail: "Status checks keep failing.",
      count: n(r.unreachable_suppliers),
      href: "/suppliers",
      severity: "high",
    },
    {
      key: "dry_run_suppliers",
      label: "Suppliers in dry-run mode",
      detail: "Orders are simulated. Nothing is printed or shipped.",
      count: n(r.dry_run_suppliers),
      href: "/suppliers",
      severity: "medium",
    },
    {
      key: "placeholder_sources",
      label: "Supply rows with placeholder data",
      detail: "Costs and SKUs are sample values, so margins are not real.",
      count: n(r.placeholder_sources),
      href: "/suppliers",
      severity: "medium",
    },
  ]
}
