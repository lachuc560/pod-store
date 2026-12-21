import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { adminSql, queryPage, queryText } from "../../../../lib/admin-request"
import { loadFulfilmentQueue, parseQueueTab } from "../../../../modules/fulfil/admin-queue"
import { isFulfilmentPaused } from "../../../../modules/fulfil/workflow"
import { POD_MODULE } from "../../../../modules/pod"
import type PodModuleService from "../../../../modules/pod/service"

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const podService = req.scope.resolve(POD_MODULE) as PodModuleService
  const { page, limit, offset } = queryPage(req.query, { limit: 25, max: 100 })

  const [queue, suppliers, pause] = await Promise.all([
    loadFulfilmentQueue(adminSql(req), {
      tab: parseQueueTab(req.query?.tab),
      supplier: queryText(req.query?.supplier),
      search: queryText(req.query?.q),
      manualReviewOnly: req.query?.manual_review === "true",
      limit,
      offset,
    }),
    podService.listAllPodSuppliers(),
    isFulfilmentPaused(req.scope, process.env),
  ])

  res.status(200).json({
    ...queue,
    page,
    limit,
    pause,
    suppliers: suppliers.map((s) => ({
      code: s.code,
      name: s.name,
      active: s.active,
      mode: s.mode,
      supplier_unreachable: Boolean(s.supplier_unreachable),
    })),
  })
}
