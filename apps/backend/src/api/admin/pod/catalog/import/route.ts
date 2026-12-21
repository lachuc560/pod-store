import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  loadBlockedTerms,
  parseBulkCatalogPayload,
  syncAdminDesignToProducts,
  type PodTemplateRecord,
} from "../../../../../lib/admin-catalog"
import { listAllPaged } from "../../../../../lib/pagination"
import { POD_MODULE } from "../../../../../modules/pod"
import type PodModuleService from "../../../../../modules/pod/service"

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = (req.body && typeof req.body === "object" ? req.body : {}) as {
    format?: "csv" | "json"
    content?: string
    dry_run?: boolean
    print_art_map?: Record<string, string>
  }

  const format = body.format === "json" ? "json" : "csv"
  const content = typeof body.content === "string" ? body.content : ""
  if (!content.trim()) {
    res.status(400).json({ error: "Import content is empty." })
    return
  }

  const podService = req.scope.resolve(POD_MODULE) as PodModuleService
  const templates = (await listAllPaged((skip, take) =>
    podService.listPodTemplates({}, { skip, take })
  )) as unknown as PodTemplateRecord[]
  const templatesByHandle = new Map(templates.map((t) => [t.handle, t]))
  const blockedTerms = loadBlockedTerms()

  let parsed
  try {
    parsed = parseBulkCatalogPayload({
      format,
      content,
      templatesByHandle,
      blockedTerms,
      printArtByKey: body.print_art_map,
    })
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : "Could not parse bulk import payload.",
    })
    return
  }

  const dryRun = body.dry_run !== false
  if (dryRun) {
    res.status(200).json({
      dry_run: true,
      ...parsed,
    })
    return
  }

  if (parsed.valid_count === 0) {
    res.status(400).json({
      error: "No valid rows to import. Fix validation errors first.",
      ...parsed,
    })
    return
  }

  let created = 0
  let updated = 0
  const importedIds: Array<{ id: string; templates: string[] }> = []

  for (const row of parsed.rows) {
    if (!row.ok || !row.normalized) continue
    const d = row.normalized
    const existingRows = await podService.listPodDesigns({ uid: d.uid }, { take: 1 })
    const existing = existingRows[0]

    if (!existing) {
      const rec = await podService.createPodDesigns({
        uid: d.uid,
        title: d.title,
        pitch: d.pitch,
        tags: d.tags as unknown as Record<string, unknown>,
        art_image_paths: d.art_image_paths as unknown as Record<string, unknown>,
        print_art: d.print_art as Record<string, unknown> | null,
        print_mode: d.print_mode,
        sample_values: d.sample_values,
        overrides: d.overrides,
        price_override: d.price_override,
        compare_at_price_override: d.compare_at_price_override,
        external_ref: d.external_ref,
        status: "draft",
        demo: false,
        source: "bulk_import",
      })
      created += 1
      importedIds.push({ id: rec.id, templates: d.templates })
    } else {
      const rec = await podService.updatePodDesigns({
        id: existing.id,
        title: d.title,
        pitch: d.pitch,
        tags: d.tags as unknown as Record<string, unknown>,
        art_image_paths: d.art_image_paths as unknown as Record<string, unknown>,
        print_art: d.print_art as Record<string, unknown> | null,
        print_mode: d.print_mode,
        price_override: d.price_override,
        compare_at_price_override: d.compare_at_price_override,
        external_ref: d.external_ref,
        status: "draft",
        source: "bulk_import",
      })
      updated += 1
      importedIds.push({ id: rec.id, templates: d.templates })
    }
  }

  for (const item of importedIds) {
    await syncAdminDesignToProducts(req.scope, item.id, item.templates)
  }

  res.status(200).json({
    dry_run: false,
    created,
    updated,
    skipped: parsed.error_count,
    total: parsed.total,
    rows: parsed.rows,
  })
}
