import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  computeTemplatePrintRequirement,
  loadCatalogFacets,
  loadTemplatePricingMap,
  type PodTemplateRecord,
} from "../../../../../lib/admin-catalog"
import { listAllPaged } from "../../../../../lib/pagination"
import { POD_MODULE } from "../../../../../modules/pod"
import type PodModuleService from "../../../../../modules/pod/service"

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const podService = req.scope.resolve(POD_MODULE) as PodModuleService
  const templates = (await listAllPaged((skip, take) =>
    podService.listPodTemplates({}, { skip, take })
  )) as unknown as PodTemplateRecord[]
  const supplySources = await podService.listAllSupplySourcesForTemplates(
    templates.map((t) => t.handle)
  )
  const pricingMap = loadTemplatePricingMap()

  const items = templates
    .map((tpl) => {
      const usSources = supplySources.filter(
        (s) =>
          s.template_handle === tpl.handle &&
          s.active &&
          s.supplier_active &&
          s.destination_countries.includes("US")
      )
      return {
        id: tpl.id,
        handle: tpl.handle,
        version: tpl.version,
        name: tpl.name,
        product_type: tpl.product_type,
        category_path: tpl.category_path,
        option_axes: tpl.option_axes || [],
        print_area: tpl.print_area,
        personaliser_config: tpl.personaliser_config,
        base_price: pricingMap.get(tpl.handle)?.base_price ?? null,
        print_requirement: computeTemplatePrintRequirement(tpl),
        us_supply_count: usSources.length,
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name))

  res.status(200).json({ templates: items, facets: loadCatalogFacets() })
}
