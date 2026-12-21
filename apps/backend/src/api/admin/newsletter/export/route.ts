import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { adminSql, queryText } from "../../../../lib/admin-request"
import { csvRow } from "../../../../lib/csv"
import { listSubscribers, parseSubscriberStatus } from "../../../../modules/analytics/subscribers"

const BATCH = 1000

const iso = (value: unknown) => (value ? new Date(value as string).toISOString() : "")

/** CSV download. People who unsubscribed are left out unless the caller asks for them. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const db = adminSql(req)
  const status = parseSubscriberStatus(req.query?.status, "subscribed")
  const search = queryText(req.query?.q)

  res.setHeader("Content-Type", "text/csv; charset=utf-8")
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="newsletter-${status}-${new Date().toISOString().slice(0, 10)}.csv"`
  )
  res.setHeader("Cache-Control", "no-store")
  res.write(csvRow(["email", "source", "consented_at", "unsubscribed_at"]))
  for (let offset = 0; ; offset += BATCH) {
    const { subscribers } = await listSubscribers(db, { status, search, limit: BATCH, offset })
    for (const s of subscribers) {
      res.write(csvRow([s.email, s.source, iso(s.consented_at), iso(s.unsubscribed_at)]))
    }
    if (subscribers.length < BATCH) break
  }
  res.end()
}
