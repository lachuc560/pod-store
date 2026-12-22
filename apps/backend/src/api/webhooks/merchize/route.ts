import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { processMerchizeWebhook } from "../../../modules/fulfil/merchize-webhook"

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const rawBody =
    (req as MedusaRequest & { rawBody?: Buffer }).rawBody ??
    Buffer.from(JSON.stringify(req.body ?? {}), "utf8")
  const headerVal = req.headers["merchize-webhook-key"]
  const webhookKeyHeader =
    typeof headerVal === "string"
      ? headerVal
      : Array.isArray(headerVal)
        ? headerVal[0]
        : undefined

  const outcome = await processMerchizeWebhook(req.scope, {
    rawBody,
    webhookKeyHeader,
    expectedKey: process.env.MERCHIZE_WEBHOOK_KEY,
    env: process.env,
  })
  res.status(outcome.status).json(outcome.body)
}
