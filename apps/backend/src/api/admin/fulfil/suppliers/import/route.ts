import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { runSupplierDataImport } from "../../../../../modules/fulfil/supplier-import"

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = (req.body || {}) as { apply?: unknown }
  const apply = body.apply === true

  try {
    const diff = await runSupplierDataImport(req.scope, { apply })
    res.status(diff.ok ? 200 : 400).json({ diff })
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : "Supplier data import failed.",
    })
  }
}
