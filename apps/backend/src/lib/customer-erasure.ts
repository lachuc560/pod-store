import type { KnexQueryLike } from "./upload-attachments"

/**
 * Deletes a shopper's personal data on request (data/pages/privacy.md promises this).
 *
 * Kept: the order itself with its email and address, for tax, accounting and disputes.
 * Removed: account, saved addresses, open carts, marketing records, support messages, the name and
 * photos on reviews, email copies, and everything typed or uploaded to personalize an order.
 */

/** How long after delivery the 30-day reprint promise can still need the personalization. */
export const REPRINT_WINDOW_DAYS = 30
/** A shipped order that never reports delivery counts as finished after this long. */
export const SHIPPED_WITHOUT_DELIVERY_DAYS = 60

const ERASED = "erased"

export interface OpenOrder {
  order_id: string
  display_id: string
  status: string
}

export function normaliseErasureEmail(raw: unknown): string {
  const email = typeof raw === "string" ? raw.trim().toLowerCase() : ""
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new Error("A full email address is required.")
  return email
}

/** Orders that still need their personalization: not finished, or inside the reprint window. */
export async function findOpenOrders(db: KnexQueryLike, email: string): Promise<OpenOrder[]> {
  const res = await db.raw(
    `select o."id" as order_id, o."display_id", coalesce(s."status", 'new') as status
       from "order" o
       left join "fulfil_order_state" s on s."order_id" = o."id" and s."deleted_at" is null
       left join lateral (
         select max(q."delivered_at") as delivered_at, max(q."shipped_at") as shipped_at
           from "fulfil_request" q where q."order_id" = o."id" and q."deleted_at" is null
       ) q on true
      where lower(o."email") = ? and o."deleted_at" is null and o."status" <> 'canceled'
        and coalesce(s."status", 'new') <> 'cancelled'
        and not coalesce(
          (s."status" = 'delivered' and q.delivered_at < now() - (? * interval '1 day'))
          or (s."status" in ('shipped', 'partially_delivered') and q.shipped_at < now() - (? * interval '1 day')),
          false)
      order by o."display_id"`,
    [email, REPRINT_WINDOW_DAYS, SHIPPED_WITHOUT_DELIVERY_DAYS]
  )
  return (res.rows || []).map((r) => ({
    order_id: String(r.order_id),
    display_id: String(r.display_id),
    status: String(r.status),
  }))
}

/** Print files of the shopper's orders. They hold the names and photos, so they go too. */
export async function listPrintFileKeys(db: KnexQueryLike, email: string): Promise<string[]> {
  const res = await db.raw(
    `select distinct l."print_file_key" as key
       from "fulfil_order_line" l join "order" o on o."id" = l."order_id"
      where lower(o."email") = ? and l."print_file_key" is not null`,
    [email]
  )
  return (res.rows || []).map((r) => String(r.key))
}

/** Products whose cached pages still show the shopper's reviews. */
export async function listReviewedProducts(db: KnexQueryLike, email: string): Promise<string[]> {
  const res = await db.raw(
    `select distinct "product_handle" as handle from "pod_review" where lower("author_email") = ?`,
    [email]
  )
  return (res.rows || []).map((r) => String(r.handle))
}

/**
 * Runs inside the caller's transaction. Returns how many rows each step touched. Uploaded photos
 * are released here and their files deleted by the hourly `cleanup-abandoned-uploads` job.
 */
export async function eraseCustomerData(
  db: KnexQueryLike,
  email: string
): Promise<Record<string, number>> {
  const orders = `(select "id" from "order" where lower("email") = ?)`
  const customers = `(select "id" from "customer" where lower("email") = ?)`
  const carts = `(select "id" from "cart" where lower("email") = ?)`
  const reviews = `(select "id" from "pod_review" where lower("author_email") = ?)`
  const tickets = `(select "id" from "support_ticket" where lower("email") = ?)`
  const release = `update "pod_upload" set "status" = 'ready', "created_at" = 'epoch', "updated_at" = now(),
    "attached_cart_id" = null, "attached_order_id" = null, "attached_entity_type" = null, "attached_entity_id" = null`

  // Rows are found through the email, so the row holding it is always changed last.
  const steps: Array<[name: string, sql: string, params: unknown[]]> = [
    [
      "uploaded_photos",
      `${release} where "attached_order_id" in ${orders} or "attached_cart_id" in ${carts}
         or ("attached_entity_type" = 'order' and "attached_entity_id" in ${orders})
         or ("attached_entity_type" = 'review' and "attached_entity_id" in ${reviews})
         or "attached_entity_id" in ${tickets}
         or "id" in (select "photo_upload_id" from "support_ticket" where lower("email") = ?)`,
      [email, email, email, email, email, email],
    ],
    [
      "personalizations",
      `update "personalisation_snapshot" set "canonical_answers" = '{}', "updated_at" = now()
        where "id" in (select l."snapshot_id" from "fulfil_order_line" l where l."order_id" in ${orders})
           or "id" in (select i."metadata"->>'_snapshot' from "order_line_item" i
                         join "order_item" oi on oi."item_id" = i."id" where oi."order_id" in ${orders})
           or "id" in (select i."metadata"->>'_snapshot' from "cart_line_item" i where i."cart_id" in ${carts})`,
      [email, email, email],
    ],
    [
      "order_lines",
      `update "order_line_item" set "metadata" = "metadata" - '_data', "updated_at" = now()
        where "metadata"->'_data' is not null
          and "id" in (select "item_id" from "order_item" where "order_id" in ${orders})`,
      [email],
    ],
    [
      "print_files",
      `update "fulfil_order_line" set "print_file_key" = null, "print_file_dev_path" = null, "updated_at" = now()
        where ("print_file_key" is not null or "print_file_dev_path" is not null) and "order_id" in ${orders}`,
      [email],
    ],
    [
      // Holds the text sent to the supplier for printing.
      "supplier_payloads",
      `update "fulfil_request" set "payload_json" = null, "updated_at" = now()
        where "payload_json" is not null and "order_id" in ${orders}`,
      [email],
    ],
    [
      // Dropped, not deleted: a missing row would be queued again.
      "shipping_emails",
      `update "fulfil_email_outbox" set "customer_email" = '${ERASED}', "payload_json" = '{}', "last_error" = null,
          "status" = case when "status" = 'sent' then 'sent' else 'dropped' end, "updated_at" = now()
        where lower("customer_email") = ?`,
      [email],
    ],
    [
      "sent_emails",
      `update "notification" set "to" = '${ERASED}', "data" = null, "provider_data" = null, "updated_at" = now()
        where lower("to") = ?`,
      [email],
    ],
    [
      "support_replies",
      `update "support_ticket_reply" set "to_email" = '${ERASED}', "body" = '${ERASED}', "updated_at" = now()
        where "ticket_id" in ${tickets}`,
      [email],
    ],
    [
      "support_tickets",
      `update "support_ticket" set "email" = '${ERASED}', "message" = '${ERASED}', "reply_note" = null,
          "photo_url" = null, "photo_upload_id" = null, "updated_at" = now()
        where lower("email") = ?`,
      [email],
    ],
    [
      "review_invites",
      `delete from "pod_review_invite" where lower("customer_email") = ?`,
      [email],
    ],
    ["review_photos", `delete from "pod_review_photo" where "review_id" in ${reviews}`, [email]],
    [
      "reviews",
      `update "pod_review" set "author_email" = '${ERASED}', "author_name" = 'Customer',
          "photos" = '{"items": []}', "has_photos" = false, "updated_at" = now()
        where lower("author_email") = ?`,
      [email],
    ],
    ["cart_reminders", `delete from "pod_cart_reminder" where lower("email") = ?`, [email]],
    ["newsletter", `delete from "newsletter_subscriber" where lower("email") = ?`, [email]],
    [
      "cart_lines",
      `update "cart_line_item" set "metadata" = "metadata" - '_data', "updated_at" = now()
        where "metadata"->'_data' is not null and "cart_id" in ${carts}`,
      [email],
    ],
    [
      "cart_addresses",
      `update "cart_address" set "first_name" = null, "last_name" = null, "company" = null, "address_1" = null,
          "address_2" = null, "city" = null, "postal_code" = null, "phone" = null, "metadata" = null, "updated_at" = now()
        where "id" in (select unnest(array["shipping_address_id", "billing_address_id"]) from "cart" where lower("email") = ?)`,
      [email],
    ],
    [
      "carts",
      `update "cart" set "email" = null, "customer_id" = null, "updated_at" = now(),
          "deleted_at" = case when "completed_at" is null then now() else "deleted_at" end
        where lower("email") = ?`,
      [email],
    ],
    [
      // An admin who shops with the same address keeps the sign-in they work with.
      "admin_sign_ins",
      `update "auth_identity" set "app_metadata" = "app_metadata" - 'customer_id', "updated_at" = now()
        where "app_metadata"->>'user_id' is not null and "app_metadata"->>'customer_id' is not null
          and "id" in (select "auth_identity_id" from "provider_identity" where lower("entity_id") = ?)`,
      [email],
    ],
    [
      "sign_ins",
      `delete from "auth_identity" where "app_metadata"->>'user_id' is null
        and "id" in (select "auth_identity_id" from "provider_identity" where lower("entity_id") = ?)`,
      [email],
    ],
    ["saved_addresses", `delete from "customer_address" where "customer_id" in ${customers}`, [email]],
    [
      "payment_profiles",
      `update "account_holder" set "email" = null, "data" = '{}', "updated_at" = now() where lower("email") = ?`,
      [email],
    ],
    [
      "accounts",
      `update "customer" set "email" = null, "first_name" = null, "last_name" = null, "company_name" = null,
          "phone" = null, "metadata" = null, "updated_at" = now(), "deleted_at" = coalesce("deleted_at", now())
        where lower("email") = ?`,
      [email],
    ],
  ]

  const counts: Record<string, number> = {}
  for (const [name, sql, params] of steps) {
    const res = await db.raw(`with touched as (${sql} returning 1) select count(*)::int as c from touched`, params)
    counts[name] = Number(res.rows?.[0]?.c ?? 0)
  }
  return counts
}
