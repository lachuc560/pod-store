import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { adminSql, queryPage, queryText } from "../../../lib/admin-request"
import { listSubscribers, parseSubscriberStatus } from "../../../modules/analytics/subscribers"

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const { page, limit, offset } = queryPage(req.query, { limit: 50, max: 200 })
  const result = await listSubscribers(adminSql(req), {
    status: parseSubscriberStatus(req.query?.status, "subscribed"),
    search: queryText(req.query?.q),
    limit,
    offset,
  })
  res.status(200).json({ ...result, page, limit })
}
