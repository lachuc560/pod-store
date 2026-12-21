import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { describeAdapterKeyStatus } from "../../../../modules/fulfil/adapters/registry"
import { POD_MODULE } from "../../../../modules/pod"
import type PodModuleService from "../../../../modules/pod/service"

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const podService = req.scope.resolve(POD_MODULE) as PodModuleService
  const [suppliers, allSources] = await Promise.all([
    podService.listAllPodSuppliers(),
    podService.listAllSupplySourcesForTemplates(),
  ])

  const countsBySupplier = new Map<
    string,
    { total: number; active: number; placeholder: number }
  >()
  for (const src of allSources) {
    const entry = countsBySupplier.get(src.supplier_code) || {
      total: 0,
      active: 0,
      placeholder: 0,
    }
    entry.total += 1
    if (src.active) entry.active += 1
    if (src.placeholder) entry.placeholder += 1
    countsBySupplier.set(src.supplier_code, entry)
  }

  const rows = suppliers.map((s) => {
    // NEVER return raw key values — only key_status ("set" | "not_set" | "not_required")
    const adapterInfo = describeAdapterKeyStatus(s.adapter_key, process.env, s.mode)
    const counts = countsBySupplier.get(s.code) || { total: 0, active: 0, placeholder: 0 }
    return {
      id: s.id,
      code: s.code,
      name: s.name,
      mode: s.mode || "dry-run",
      active: Boolean(s.active),
      submissions_paused: Boolean(s.submissions_paused),
      consecutive_poll_failures: Number(s.consecutive_poll_failures || 0),
      supplier_unreachable: Boolean(s.supplier_unreachable),
      last_poll_error: s.last_poll_error ?? null,
      last_poll_error_at: s.last_poll_error_at ?? null,
      ship_from_countries: Array.isArray(s.ship_from_countries) ? s.ship_from_countries : [],
      adapter_key: adapterInfo.configured_key,
      effective_adapter_key: adapterInfo.effective_key,
      key_status: adapterInfo.key_status,
      required_env_vars: adapterInfo.required_env_vars,
      source_counts: counts,
    }
  })

  res.status(200).json({ suppliers: rows })
}
