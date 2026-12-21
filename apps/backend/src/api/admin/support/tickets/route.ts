import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { adminSql, likePattern, queryPage, queryText, sqlRows } from "../../../../lib/admin-request"

/** A reply the customer did not get, or may not have. Alias `t` is the ticket. */
const FAILED_REPLY = `exists (select 1 from "support_ticket_reply" r
  where r."ticket_id" = t."id" and r."deleted_at" is null
    and (r."status" in ('failed', 'unknown')
      or (r."status" = 'sending' and r."claimed_at" < now() - interval '2 minutes')))`

const ALLOWED_STATUSES = new Set(["new", "open", "closed"])

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const status = queryText(req.query?.status).toLowerCase()
  if (status && !ALLOWED_STATUSES.has(status)) {
    res.status(400).json({ error: 'Invalid status filter. Use "new", "open", or "closed".' })
    return
  }
  const { page, limit, offset } = queryPage(req.query, { limit: 25, max: 100 })
  const search = queryText(req.query?.q)
  const db = adminSql(req)

  // Order numbers are stored as the shopper typed them, with or without "#".
  const searchSql = search
    ? `and (t."email" ilike ? or t."ticket_number" ilike ? or ltrim(coalesce(t."order_number", ''), '#') ilike ?)`
    : ""
  const failedOnly = req.query?.failed === "1"
  const searchParams = search
    ? [likePattern(search), likePattern(search), likePattern(search.replace(/^#/, ""))]
    : []

  const [countRows, tickets] = await Promise.all([
    sqlRows<{ status: string; n: string; failed: string }>(
      db,
      `select t."status", count(*) as n, count(*) filter (where ${FAILED_REPLY}) as failed from "support_ticket" t
       where t."deleted_at" is null ${searchSql} group by t."status"`,
      searchParams
    ),
    sqlRows<Record<string, unknown>>(
      db,
      `select t."id", t."ticket_number", t."topic", t."order_number", t."product_title", t."email",
              left(t."message", 160) as "message_preview", t."photo_upload_id" is not null as "has_photo",
              t."status", t."replied_at", t."created_at",
              (select count(*)::int from "support_ticket_reply" r
                where r."ticket_id" = t."id" and r."deleted_at" is null and r."status" = 'sent') as "reply_count",
              ${FAILED_REPLY} as "has_failed_reply"
       from "support_ticket" t
       where t."deleted_at" is null ${searchSql} ${status ? `and t."status" = ?` : ""} ${failedOnly ? `and ${FAILED_REPLY}` : ""}
       order by t."created_at" desc, t."id" desc
       limit ? offset ?`,
      [...searchParams, ...(status ? [status] : []), limit, offset]
    ),
  ])

  const counts = { all: 0, new: 0, open: 0, closed: 0, failed: 0 }
  for (const row of countRows) {
    const n = Number(row.n)
    counts.all += n
    counts.failed += Number(row.failed)
    if (row.status === "new" || row.status === "open" || row.status === "closed") counts[row.status] = n
  }

  res.status(200).json({
    tickets,
    counts,
    total: failedOnly ? counts.failed : status ? counts[status as "new" | "open" | "closed"] : counts.all,
    page,
    limit,
  })
}
