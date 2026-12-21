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
} from "../../../../../../lib/admin-catalog"
import { graphAllPaged, listAllPaged, type QueryGraphLike } from "../../../../../../lib/pagination"
import { POD_MODULE } from "../../../../../../modules/pod"
import type PodModuleService from "../../../../../../modules/pod/service"

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = String(req.params?.id || "").trim()
  const podService = req.scope.resolve(POD_MODULE) as PodModuleService
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike

  const rows = await podService.listPodDesigns({ id }, { take: 1 })
  const design = rows[0]
  if (!design) {
    res.status(404).json({ error: "Design not found." })
    return
  }

  const [templates, supplySources, productGraphs] = await Promise.all([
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

  const linked = productGraphs
    .filter((p) => p.pod_design?.id === design.id)
    .map((p) => ({
      id: p.id,
      handle: p.handle,
      status: p.status,
      template_handle: p.pod_template?.handle || "",
    }))

  const templateHandles = [...new Set(linked.map((p) => p.template_handle).filter(Boolean))]
  const templatesByHandle = new Map(
    (templates as unknown as PodTemplateRecord[]).map((t) => [t.handle, t])
  )
  const selectedTemplates = templateHandles
    .map((h) => templatesByHandle.get(h))
    .filter((t): t is PodTemplateRecord => Boolean(t))

  const artImages = Array.isArray(design.art_image_paths)
    ? (design.art_image_paths as unknown as string[])
    : []
  const publishability = evaluateDesignPublishability(
    {
      art_image_paths: artImages,
      print_art: (design.print_art as Record<string, string> | null) ?? null,
      print_mode: (design.print_mode as "art-and-text" | "text-only") || "art-and-text",
      price_override:
        design.price_override !== null && design.price_override !== undefined
          ? Number(design.price_override)
          : null,
    },
    selectedTemplates,
    supplySources,
    loadTemplatePricingMap()
  )

  res.status(200).json({
    design: {
      ...design,
      art_image_paths: artImages,
      template_handles: templateHandles,
      products: linked,
      publishability,
    },
  })
}

export async function PATCH(req: MedusaRequest, res: MedusaResponse) {
  const id = String(req.params?.id || "").trim()
  const podService = req.scope.resolve(POD_MODULE) as PodModuleService
  const existingRows = await podService.listPodDesigns({ id }, { take: 1 })
  const existing = existingRows[0]
  if (!existing) {
    res.status(404).json({ error: "Design not found." })
    return
  }

  const body = (req.body && typeof req.body === "object" ? req.body : {}) as Partial<AdminDesignInput>
  const templates = (await listAllPaged((skip, take) =>
    podService.listPodTemplates({}, { skip, take })
  )) as unknown as PodTemplateRecord[]
  const templatesByHandle = new Map(templates.map((t) => [t.handle, t]))

  const mergedInput: AdminDesignInput = {
    uid: existing.uid,
    title: body.title ?? existing.title,
    pitch: body.pitch ?? existing.pitch,
    templates: Array.isArray(body.templates) ? body.templates : [],
    tags: body.tags ?? (existing.tags as AdminDesignInput["tags"]),
    art_image_paths: Array.isArray(body.art_image_paths)
      ? body.art_image_paths
      : ((existing.art_image_paths as unknown as string[]) || []),
    print_art:
      body.print_art !== undefined
        ? body.print_art
        : ((existing.print_art as Record<string, string> | null) ?? null),
    print_mode:
      body.print_mode ?? ((existing.print_mode as "art-and-text" | "text-only") || "art-and-text"),
    sample_values:
      body.sample_values !== undefined
        ? body.sample_values
        : ((existing.sample_values as Record<string, unknown> | null) ?? null),
    overrides:
      body.overrides !== undefined
        ? body.overrides
        : ((existing.overrides as Record<string, unknown> | null) ?? null),
    price_override:
      body.price_override !== undefined
        ? body.price_override
        : existing.price_override !== null && existing.price_override !== undefined
          ? Number(existing.price_override)
          : null,
    compare_at_price_override:
      body.compare_at_price_override !== undefined
        ? body.compare_at_price_override
        : existing.compare_at_price_override !== null &&
            existing.compare_at_price_override !== undefined
          ? Number(existing.compare_at_price_override)
          : null,
    external_ref:
      body.external_ref !== undefined ? body.external_ref : (existing.external_ref ?? null),
    status: body.status ?? (existing.status as "draft" | "ready"),
    source:
      ((existing as { source?: string }).source as AdminDesignInput["source"]) || "admin",
  }

  const validated = validateAdminDesignInput(
    mergedInput,
    templatesByHandle,
    loadBlockedTerms()
  )
  if (!validated.ok) {
    res.status(400).json({ error: validated.errors[0], errors: validated.errors })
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

  const updated = await podService.updatePodDesigns({
    id: existing.id,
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
  })

  const syncRes = await syncAdminDesignToProducts(
    req.scope,
    updated.id,
    validated.value.templates
  )

  res.status(200).json({
    design: updated,
    products: syncRes.products,
  })
}

export async function DELETE(req: MedusaRequest, res: MedusaResponse) {
  const id = String(req.params?.id || "").trim()
  const podService = req.scope.resolve(POD_MODULE) as PodModuleService
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
  const existingRows = await podService.listPodDesigns({ id }, { take: 1 })
  const existing = existingRows[0]
  if (!existing) {
    res.status(404).json({ error: "Design not found." })
    return
  }

  await podService.updatePodDesigns({ id: existing.id, status: "draft" })
  const productGraphs = await graphAllPaged<{
    id: string
    pod_design?: { id: string } | null
    pod_template?: { handle: string } | null
  }>(query, "product", ["id", "pod_design.id", "pod_template.handle"])
  const templateHandles = productGraphs
    .filter((p) => p.pod_design?.id === existing.id)
    .map((p) => p.pod_template?.handle || "")
    .filter(Boolean)

  const syncRes = await syncAdminDesignToProducts(req.scope, existing.id, templateHandles)
  res.status(200).json({
    ok: true,
    status: "draft",
    products: syncRes.products,
  })
}
