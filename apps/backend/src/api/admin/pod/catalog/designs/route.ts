import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  evaluateDesignPublishability,
  loadBlockedTerms,
  loadTemplatePricingMap,
  syncAdminDesignToProducts,
  validateAdminDesignInput,
  type AdminDesignInput,
  type PodTemplateRecord,
} from "../../../../../lib/admin-catalog"
import { queryPage, queryText } from "../../../../../lib/admin-request"
import { graphAllPaged, listAllPaged, type QueryGraphLike } from "../../../../../lib/pagination"
import { POD_MODULE } from "../../../../../modules/pod"
import type PodModuleService from "../../../../../modules/pod/service"

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const podService = req.scope.resolve(POD_MODULE) as PodModuleService
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike

  const q = queryText(req.query?.q, 120).toLowerCase()
  const statusFilter = queryText(req.query?.status, 24)
  const sourceFilter = queryText(req.query?.source, 24)
  const templateFilter = queryText(req.query?.template, 64)
  const { page, limit, offset } = queryPage(req.query, { limit: 25, max: 100 })

  const [designs, templates, supplySources, productGraphs] = await Promise.all([
    listAllPaged((skip, take) => podService.listPodDesigns({}, { skip, take })),
    listAllPaged((skip, take) => podService.listPodTemplates({}, { skip, take })),
    podService.listAllSupplySourcesForTemplates(),
    graphAllPaged<{
      id: string
      handle: string
      status: string
      pod_design?: { id: string } | null
      pod_template?: { handle: string } | null
    }>(query, "product", [
      "id",
      "handle",
      "status",
      "pod_design.id",
      "pod_template.handle",
    ]),
  ])

  const templatesByHandle = new Map(
    (templates as unknown as PodTemplateRecord[]).map((t) => [t.handle, t])
  )
  const pricingMap = loadTemplatePricingMap()

  const productsByDesignId = new Map<
    string,
    Array<{ id: string; handle: string; status: string; template_handle: string }>
  >()
  for (const p of productGraphs) {
    const dId = p.pod_design?.id
    if (!dId) continue
    const list = productsByDesignId.get(dId) || []
    list.push({
      id: p.id,
      handle: p.handle,
      status: p.status,
      template_handle: p.pod_template?.handle || "",
    })
    productsByDesignId.set(dId, list)
  }

  const enriched = designs
    .map((d) => {
      const linked = productsByDesignId.get(d.id) || []
      const templateHandles = [...new Set(linked.map((p) => p.template_handle).filter(Boolean))]
      const selectedTemplates = templateHandles
        .map((h) => templatesByHandle.get(h))
        .filter((t): t is PodTemplateRecord => Boolean(t))
      const artImages = Array.isArray(d.art_image_paths)
        ? (d.art_image_paths as unknown as string[])
        : []
      const publishability = evaluateDesignPublishability(
        {
          art_image_paths: artImages,
          print_art: (d.print_art as Record<string, string> | null) ?? null,
          print_mode: (d.print_mode as "art-and-text" | "text-only") || "art-and-text",
          price_override:
            d.price_override !== null && d.price_override !== undefined
              ? Number(d.price_override)
              : null,
        },
        selectedTemplates,
        supplySources,
        pricingMap
      )
      return {
        id: d.id,
        uid: d.uid,
        title: d.title,
        pitch: d.pitch,
        status: d.status,
        source: (d as { source?: string }).source || "repo_seed",
        demo: Boolean(d.demo),
        print_mode: d.print_mode,
        art_image_paths: artImages,
        print_art: (d.print_art as Record<string, string> | null) ?? null,
        tags: d.tags,
        price_override: d.price_override ?? null,
        compare_at_price_override: d.compare_at_price_override ?? null,
        external_ref: d.external_ref ?? null,
        template_handles: templateHandles,
        products: linked,
        publishability,
      }
    })
    .filter((item) => {
      if (q && !item.title.toLowerCase().includes(q) && !item.uid.toLowerCase().includes(q)) {
        return false
      }
      if (statusFilter && statusFilter !== "all" && item.status !== statusFilter) {
        return false
      }
      if (sourceFilter && sourceFilter !== "all" && item.source !== sourceFilter) {
        return false
      }
      if (templateFilter && !item.template_handles.includes(templateFilter)) {
        return false
      }
      return true
    })
    .sort((a, b) => a.uid.localeCompare(b.uid))

  const paged = enriched.slice(offset, offset + limit)
  res.status(200).json({
    designs: paged,
    total: enriched.length,
    page,
    limit,
  })
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const podService = req.scope.resolve(POD_MODULE) as PodModuleService
  const body = (req.body && typeof req.body === "object" ? req.body : {}) as AdminDesignInput

  const templates = (await listAllPaged((skip, take) =>
    podService.listPodTemplates({}, { skip, take })
  )) as unknown as PodTemplateRecord[]
  const templatesByHandle = new Map(templates.map((t) => [t.handle, t]))
  const blockedTerms = loadBlockedTerms()

  const validated = validateAdminDesignInput(
    { ...body, source: "admin" },
    templatesByHandle,
    blockedTerms
  )
  if (!validated.ok) {
    res.status(400).json({ error: validated.errors[0], errors: validated.errors })
    return
  }

  const existing = await podService.listPodDesigns({ uid: validated.value.uid }, { take: 1 })
  if (existing.length > 0) {
    res.status(409).json({
      error: `A design with UID "${validated.value.uid}" already exists.`,
    })
    return
  }

  if (validated.value.status === "ready") {
    const supplySources = await podService.listAllSupplySourcesForTemplates(
      validated.value.templates
    )
    const selectedTemplates = validated.value.templates
      .map((h) => templatesByHandle.get(h))
      .filter((t): t is PodTemplateRecord => Boolean(t))
    const check = evaluateDesignPublishability(
      validated.value,
      selectedTemplates,
      supplySources,
      loadTemplatePricingMap()
    )
    if (!check.publishable) {
      res.status(400).json({
        error: check.blockers[0] || "Design is not ready to publish.",
        blockers: check.blockers,
      })
      return
    }
  }

  const created = await podService.createPodDesigns({
    uid: validated.value.uid,
    title: validated.value.title,
    pitch: validated.value.pitch,
    tags: validated.value.tags as unknown as Record<string, unknown>,
    art_image_paths: validated.value.art_image_paths as unknown as Record<string, unknown>,
    print_art: validated.value.print_art as Record<string, unknown> | null,
    print_mode: validated.value.print_mode,
    sample_values: validated.value.sample_values,
    overrides: validated.value.overrides,
    price_override: validated.value.price_override,
    compare_at_price_override: validated.value.compare_at_price_override,
    external_ref: validated.value.external_ref,
    status: validated.value.status,
    demo: false,
    source: "admin",
  })

  const syncRes = await syncAdminDesignToProducts(
    req.scope,
    created.id,
    validated.value.templates
  )

  res.status(201).json({
    design: created,
    products: syncRes.products,
  })
}
