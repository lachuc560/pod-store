import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { existsSync, readFileSync } from "node:fs"
import { basename } from "node:path"
import { FULFIL_MODULE } from "../../../../../../modules/fulfil"
import type FulfilModuleService from "../../../../../../modules/fulfil/service"

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const requestId = String(req.params?.id || "").trim()
  if (!requestId) {
    res.status(400).json({ error: "Request id is required." })
    return
  }

  const fulfilService = req.scope.resolve(FULFIL_MODULE) as FulfilModuleService
  const rows = await fulfilService.listFulfilRequests({ id: requestId }, { take: 1 })
  const row = rows[0]
  if (!row || !row.manual_export_csv_path || !existsSync(row.manual_export_csv_path)) {
    res.status(404).json({ error: "Manual export CSV not found for this fulfillment request." })
    return
  }

  const csv = readFileSync(row.manual_export_csv_path, "utf8")
  res.setHeader("Content-Type", "text/csv; charset=utf-8")
  res.setHeader("Content-Disposition", `attachment; filename="${basename(row.manual_export_csv_path)}"`)
  res.setHeader("Cache-Control", "no-store")
  res.status(200).send(csv)
}
