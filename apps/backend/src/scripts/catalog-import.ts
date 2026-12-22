import { revalidateStorefrontTags } from "../lib/storefront-revalidate"
import type { ExecArgs, MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  createProductCategoriesWorkflow,
  createProductsWorkflow,
  updateProductCategoriesWorkflow,
  updateProductsWorkflow,
} from "@medusajs/medusa/core-flows"
import {
  buildProductHandle,
  buildVariantKey,
  buildVariantSku,
  computeVariantPrice,
  expandTemplateVariants,
  loadCatalogFromDir,
} from "../lib/catalog-data"
import { graphAllPaged, listAllPaged, type QueryGraphLike } from "../lib/pagination"
import { syncProductsInSearch } from "../lib/search-index"
import { POD_MODULE } from "../modules/pod"
import type PodModuleService from "../modules/pod/service"
import {
  selectSupplySourceFromList,
  type SupplySourceCandidate,
} from "../modules/pod/supply-selection"

export const CATALOG_IMPORT_LOCK_KEY = 746_192_837

export interface EntityCounters {
  created: number
  updated: number
  unchanged: number
  deactivated: number
}

function emptyCounters(): EntityCounters {
  return { created: 0, updated: 0, unchanged: 0, deactivated: 0 }
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`
  }
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`
}

function sameValue(a: unknown, b: unknown): boolean {
  return stableStringify(a) === stableStringify(b)
}

interface PgClientLike {
  query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>
}

interface KnexConnectionLike {
  client: {
    acquireConnection(): Promise<PgClientLike>
    releaseConnection(conn: PgClientLike): Promise<void> | void
  }
}

export async function withImportAdvisoryLock<T>(
  pgConnection: KnexConnectionLike,
  fn: () => Promise<T>
): Promise<T> {
  const conn = await pgConnection.client.acquireConnection()
  let locked = false
  try {
    const res = await conn.query("SELECT pg_try_advisory_lock($1) AS locked", [
      CATALOG_IMPORT_LOCK_KEY,
    ])
    locked = Boolean(res.rows?.[0]?.locked)
    if (!locked) {
      throw new Error(
        "Another live catalog import is already running (could not acquire Postgres advisory lock)."
      )
    }
    return await fn()
  } finally {
    if (locked) {
      try {
        await conn.query("SELECT pg_advisory_unlock($1)", [CATALOG_IMPORT_LOCK_KEY])
      } catch {
        // Best-effort unlock; closing/releasing connection also cleans up if needed
      }
    }
    await pgConnection.client.releaseConnection(conn)
  }
}

export interface ProductGraph {
  id: string
  handle: string
  title: string
  description?: string | null
  status: string
  thumbnail?: string | null
  images?: Array<{ url: string }>
  categories?: Array<{ id: string }>
  sales_channels?: Array<{ id: string }>
  options?: Array<{ id: string; title: string; values?: Array<{ value: string }> }>
  variants?: Array<{
    id: string
    sku?: string | null
    title: string
    metadata?: Record<string, unknown> | null
    options?: Array<{ value: string; option?: { title: string } }>
    prices?: Array<{ amount: number; currency_code: string }>
  }>
  pod_template?: { id: string; handle?: string } | null
  pod_design?: { id: string; uid?: string; source?: string | null } | null
}

export function normalizeCatalogImageUrl(raw: string): string {
  const trimmed = String(raw || "").trim()
  if (!trimmed) return ""
  if (
    trimmed.startsWith("/") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://")
  ) {
    return trimmed
  }
  return `/${trimmed}`
}

function extractVariantKeyFromGraph(
  v: NonNullable<ProductGraph["variants"]>[number]
): string {
  const optMap: Record<string, string> = {}
  for (const ov of v.options || []) {
    if (ov.option?.title) {
      optMap[ov.option.title] = ov.value
    }
  }
  return buildVariantKey(optMap)
}

export async function runCatalogImport(
  container: MedusaContainer,
  options: { isLive?: boolean; dataDir?: string } = {}
): Promise<{
  totals: EntityCounters
  perEntity: Record<string, EntityCounters>
  syncedProductIds: string[]
}> {
  const isLive = options.isLive ?? process.env.CATALOG_IMPORT_LIVE === "1"
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const podService = container.resolve<PodModuleService>(POD_MODULE)
  const productService = container.resolve(Modules.PRODUCT)
  const salesChannelService = container.resolve(Modules.SALES_CHANNEL)
  const link = container.resolve(ContainerRegistrationKeys.LINK)
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike

  type KnexTableUpdater = (table: string) => {
    where(cond: Record<string, unknown>): {
      update(values: Record<string, unknown>): Promise<unknown>
    }
  }
  let knexTable: KnexTableUpdater | null = null
  try {
    const resolved = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as unknown
    if (typeof resolved === "function") {
      knexTable = resolved as KnexTableUpdater
    }
  } catch {
    knexTable = null
  }

  const catalog = loadCatalogFromDir(options.dataDir)

  const perEntity: Record<string, EntityCounters> = {
    categories: emptyCounters(),
    templates: emptyCounters(),
    suppliers: emptyCounters(),
    supply_sources: emptyCounters(),
    designs: emptyCounters(),
    products: emptyCounters(),
    links: emptyCounters(),
  }

  const changedProductIds = new Set<string>()
  const changedDesignIds = new Set<string>()
  const changedTemplateHandles = new Set<string>()
  const changedSupplierCodes = new Set<string>()

  logger.info(
    `Catalog import starting (mode=${isLive ? "LIVE" : "DRY-RUN"}): ` +
      `${catalog.templates.length} templates, ${catalog.suppliers.length} suppliers, ` +
      `${catalog.supplySources.length} supply sources, ${catalog.designs.length} designs`
  )

  const salesChannels = await salesChannelService.listSalesChannels({
    name: "Default Sales Channel",
  })
  const defaultSalesChannel = salesChannels[0]
  if (!defaultSalesChannel) {
    throw new Error(
      "Default Sales Channel not found. Run pnpm --filter backend run seed:base first."
    )
  }

  // 1. Categories (paged, no fixed take)
  const existingCategories = await listAllPaged((skip, take) =>
    productService.listProductCategories({}, { skip, take })
  )
  const categoryByHandle = new Map(existingCategories.map((c) => [c.handle, c]))
  const categoryIdByPath = new Map<string, string>()

  for (const group of catalog.categories.groups) {
    const existingGroup = categoryByHandle.get(group.slug)
    let groupId = existingGroup?.id || `dry_cat_${group.slug}`

    if (!existingGroup) {
      perEntity.categories.created += 1
      if (isLive) {
        const { result } = await createProductCategoriesWorkflow(container).run({
          input: {
            product_categories: [
              {
                name: group.name,
                handle: group.slug,
                description: group.description || "",
                is_active: true,
                is_internal: false,
              },
            ],
          },
        })
        groupId = result[0].id
        categoryByHandle.set(group.slug, result[0])
      }
    } else {
      const desiredDesc = group.description || ""
      if (
        existingGroup.name !== group.name ||
        (existingGroup.description || "") !== desiredDesc ||
        !existingGroup.is_active
      ) {
        perEntity.categories.updated += 1
        if (isLive) {
          await updateProductCategoriesWorkflow(container).run({
            input: {
              selector: { id: existingGroup.id },
              update: {
                name: group.name,
                description: desiredDesc,
                is_active: true,
              },
            },
          })
        }
      } else {
        perEntity.categories.unchanged += 1
      }
    }

    for (const typeDef of group.types) {
      const existingChild = categoryByHandle.get(typeDef.slug)
      let childId = existingChild?.id || `dry_cat_${typeDef.slug}`
      if (!existingChild) {
        perEntity.categories.created += 1
        if (isLive) {
          const { result } = await createProductCategoriesWorkflow(container).run({
            input: {
              product_categories: [
                {
                  name: typeDef.name,
                  handle: typeDef.slug,
                  parent_category_id: groupId,
                  is_active: true,
                  is_internal: false,
                },
              ],
            },
          })
          childId = result[0].id
          categoryByHandle.set(typeDef.slug, result[0])
        }
      } else {
        if (
          existingChild.name !== typeDef.name ||
          existingChild.parent_category_id !== groupId ||
          !existingChild.is_active
        ) {
          perEntity.categories.updated += 1
          if (isLive) {
            await updateProductCategoriesWorkflow(container).run({
              input: {
                selector: { id: existingChild.id },
                update: {
                  name: typeDef.name,
                  parent_category_id: groupId,
                  is_active: true,
                },
              },
            })
          }
        } else {
          perEntity.categories.unchanged += 1
        }
      }
      categoryIdByPath.set(`${group.name}/${typeDef.name}`, childId)
    }
  }

  // 2. Pod templates (paged)
  const existingTemplates = await listAllPaged((skip, take) =>
    podService.listPodTemplates({}, { skip, take })
  )
  const templateRowByHandle = new Map(existingTemplates.map((t) => [t.handle, t]))
  const templateDataByHandle = new Map(catalog.templates.map((t) => [t.handle, t]))

  for (const tpl of catalog.templates) {
    const existing = templateRowByHandle.get(tpl.handle)
    const payload = {
      handle: tpl.handle,
      version: tpl.version,
      name: tpl.name,
      product_type: tpl.product_type,
      category_path: tpl.category_path,
      print_area: tpl.print_area,
      personaliser_config: tpl.personaliser_config,
      option_axes: tpl.option_axes as unknown as Record<string, unknown>,
      size_chart: tpl.size_chart,
      gallery: Array.isArray(tpl.gallery) && tpl.gallery.length > 0 ? { items: tpl.gallery } : null,
    }

    if (!existing) {
      perEntity.templates.created += 1
      changedTemplateHandles.add(tpl.handle)
      if (isLive) {
        const created = await podService.createPodTemplates(payload)
        templateRowByHandle.set(tpl.handle, created)
      }
    } else {
      const changed =
        existing.version !== payload.version ||
        existing.name !== payload.name ||
        existing.product_type !== payload.product_type ||
        existing.category_path !== payload.category_path ||
        !sameValue(existing.print_area, payload.print_area) ||
        !sameValue(existing.personaliser_config, payload.personaliser_config) ||
        !sameValue(existing.option_axes, payload.option_axes) ||
        !sameValue(existing.size_chart ?? null, payload.size_chart ?? null) ||
        !sameValue(existing.gallery ?? null, payload.gallery ?? null)

      if (changed) {
        perEntity.templates.updated += 1
        changedTemplateHandles.add(tpl.handle)
        if (isLive) {
          const updated = await podService.updatePodTemplates({
            id: existing.id,
            ...payload,
          })
          // Medusa's MikroORM repository uses mergeObjectProperties:true on update, which leaves
          // deleted nested keys (e.g. removed print_area.sizes entries) in JSONB columns.
          // Overwrite JSONB columns verbatim so repeated imports remain strictly idempotent.
          if (knexTable) {
            await knexTable("pod_template")
              .where({ id: existing.id })
              .update({
                print_area: JSON.stringify(payload.print_area),
                personaliser_config: JSON.stringify(payload.personaliser_config),
                option_axes: JSON.stringify(payload.option_axes),
                size_chart: payload.size_chart === null ? null : JSON.stringify(payload.size_chart),
                gallery: payload.gallery === null ? null : JSON.stringify(payload.gallery),
              })
          }
          templateRowByHandle.set(tpl.handle, { ...updated, ...payload })
        }
      } else {
        perEntity.templates.unchanged += 1
      }
    }
  }

  // 3. Pod suppliers (paged)
  const existingSuppliers = await listAllPaged((skip, take) =>
    podService.listPodSuppliers({}, { skip, take })
  )
  const supplierRowByCode = new Map(existingSuppliers.map((s) => [s.code, s]))

  for (const sup of catalog.suppliers) {
    const existing = supplierRowByCode.get(sup.code)
    const payload = {
      code: sup.code,
      name: sup.name,
      adapter_key: sup.adapter_key,
      mode: (sup.mode || "dry-run") as "dry-run" | "manual" | "live",
      active: sup.active,
      ship_from_countries: sup.ship_from_countries as unknown as Record<string, unknown>,
    }
    if (!existing) {
      perEntity.suppliers.created += 1
      changedSupplierCodes.add(sup.code)
      if (isLive) {
        const created = await podService.createPodSuppliers(payload)
        supplierRowByCode.set(sup.code, created)
      }
    } else {
      const changed =
        existing.name !== payload.name ||
        existing.adapter_key !== payload.adapter_key ||
        ((existing as { mode?: string }).mode || "dry-run") !== payload.mode ||
        existing.active !== payload.active ||
        !sameValue(existing.ship_from_countries, payload.ship_from_countries)
      if (changed) {
        perEntity.suppliers.updated += 1
        changedSupplierCodes.add(sup.code)
        if (isLive) {
          const updated = await podService.updatePodSuppliers({
            id: existing.id,
            ...payload,
          })
          supplierRowByCode.set(sup.code, updated)
        }
      } else {
        perEntity.suppliers.unchanged += 1
      }
    }
  }

  // 4. Pod supply sources (paged, identity = supplier + template + variant_key + ship_from)
  const existingSources = await listAllPaged((skip, take) =>
    podService.listPodSupplySources({}, { skip, take })
  )
  const sourceKey = (s: {
    supplier_code: string
    template_handle: string
    variant_key: string
    ship_from_country: string
  }) => `${s.supplier_code}::${s.template_handle}::${s.variant_key}::${s.ship_from_country}`

  const sourceRowByKey = new Map(existingSources.map((s) => [sourceKey(s), s]))
  const incomingSourceKeys = new Set<string>()

  for (const src of catalog.supplySources) {
    const key = sourceKey(src)
    incomingSourceKeys.add(key)
    const existing = sourceRowByKey.get(key)
    const payload = {
      template_handle: src.template_handle,
      variant_option_values: src.variant_option_values,
      variant_key: src.variant_key,
      supplier_code: src.supplier_code,
      supplier_sku: src.supplier_sku,
      cost_minor: src.cost_minor,
      currency: src.currency,
      production_days_min: src.production_days_min,
      production_days_max: src.production_days_max,
      ship_from_country: src.ship_from_country,
      destination_countries: src.destination_countries as unknown as Record<string, unknown>,
      priority: src.priority,
      active: src.active,
      placeholder: src.placeholder,
    }
    if (!existing) {
      perEntity.supply_sources.created += 1
      changedTemplateHandles.add(src.template_handle)
      if (isLive) {
        const created = await podService.createPodSupplySources(payload)
        sourceRowByKey.set(key, created)
      }
    } else {
      const changed =
        existing.supplier_sku !== payload.supplier_sku ||
        Number(existing.cost_minor) !== Number(payload.cost_minor) ||
        existing.currency !== payload.currency ||
        existing.production_days_min !== payload.production_days_min ||
        existing.production_days_max !== payload.production_days_max ||
        existing.ship_from_country !== payload.ship_from_country ||
        existing.priority !== payload.priority ||
        existing.active !== payload.active ||
        existing.placeholder !== payload.placeholder ||
        !sameValue(existing.variant_option_values, payload.variant_option_values) ||
        !sameValue(existing.destination_countries, payload.destination_countries)

      if (changed) {
        perEntity.supply_sources.updated += 1
        changedTemplateHandles.add(src.template_handle)
        if (isLive) {
          const updated = await podService.updatePodSupplySources({
            id: existing.id,
            ...payload,
          })
          sourceRowByKey.set(key, updated)
        }
      } else {
        perEntity.supply_sources.unchanged += 1
      }
    }
  }

  // Snapshot semantics for supply sources missing from data/
  for (const existing of existingSources) {
    const key = sourceKey(existing)
    if (changedSupplierCodes.has(existing.supplier_code)) {
      changedTemplateHandles.add(existing.template_handle)
    }
    if (!incomingSourceKeys.has(key) && existing.active) {
      perEntity.supply_sources.deactivated += 1
      changedTemplateHandles.add(existing.template_handle)
      if (!isLive) {
        console.log(`DRY-RUN deactivate supply_source ${key}`)
      } else {
        await podService.updatePodSupplySources({
          id: existing.id,
          active: false,
        })
      }
    }
  }

  // Build effective supply source list for publishability rule (item 6 & 8)
  const supplierActiveByCode = new Map(catalog.suppliers.map((s) => [s.code, s.active]))
  const effectiveSupplySources: SupplySourceCandidate[] = catalog.supplySources.map((s) => ({
    template_handle: s.template_handle,
    variant_key: s.variant_key,
    supplier_code: s.supplier_code,
    supplier_sku: s.supplier_sku,
    cost_minor: s.cost_minor,
    currency: s.currency,
    production_days_min: s.production_days_min,
    production_days_max: s.production_days_max,
    ship_from_country: s.ship_from_country,
    destination_countries: s.destination_countries,
    priority: s.priority,
    active: s.active,
    supplier_active: supplierActiveByCode.get(s.supplier_code) ?? false,
    placeholder: s.placeholder,
  }))

  // 5. Pod designs (paged)
  const existingDesigns = await listAllPaged((skip, take) =>
    podService.listPodDesigns({}, { skip, take })
  )
  const designRowByUid = new Map(existingDesigns.map((d) => [d.uid, d]))
  const incomingDesignUids = new Set<string>()

  for (const d of catalog.designs) {
    incomingDesignUids.add(d.uid)
    const existing = designRowByUid.get(d.uid)
    const payload = {
      uid: d.uid,
      title: d.title,
      pitch: d.pitch,
      tags: d.tags as unknown as Record<string, unknown>,
      art_image_paths: d.art_image_paths as unknown as Record<string, unknown>,
      print_art: (d.print_art ?? null) as Record<string, unknown> | null,
      print_mode: (d.print_mode || "art-and-text") as "art-and-text" | "text-only",
      sample_values: d.sample_values,
      overrides: d.overrides,
      status: d.status,
      demo: Boolean(d.demo),
    }
    if (!existing) {
      perEntity.designs.created += 1
      if (isLive) {
        const created = await podService.createPodDesigns(payload)
        designRowByUid.set(d.uid, created)
        changedDesignIds.add(created.id)
      }
    } else {
      const changed =
        existing.title !== payload.title ||
        existing.pitch !== payload.pitch ||
        existing.status !== payload.status ||
        Boolean((existing as { demo?: boolean }).demo) !== payload.demo ||
        !sameValue(existing.tags, payload.tags) ||
        !sameValue(existing.art_image_paths, payload.art_image_paths) ||
        !sameValue((existing as { print_art?: unknown }).print_art ?? null, payload.print_art ?? null) ||
        ((existing as { print_mode?: string }).print_mode || "art-and-text") !== payload.print_mode ||
        !sameValue(existing.sample_values ?? null, payload.sample_values ?? null) ||
        !sameValue(existing.overrides ?? null, payload.overrides ?? null)

      if (changed) {
        perEntity.designs.updated += 1
        changedDesignIds.add(existing.id)
        if (isLive) {
          const updated = await podService.updatePodDesigns({
            id: existing.id,
            ...payload,
          })
          designRowByUid.set(d.uid, updated)
        }
      } else {
        perEntity.designs.unchanged += 1
      }
    }
  }

  // Snapshot semantics for repo_seed designs missing from data/ (preserve admin/bulk_import designs)
  for (const existing of existingDesigns) {
    const existingSource = (existing as { source?: string | null }).source || "repo_seed"
    if (existingSource === "admin" || existingSource === "bulk_import") {
      continue
    }
    if (!incomingDesignUids.has(existing.uid) && existing.status !== "draft") {
      perEntity.designs.deactivated += 1
      changedDesignIds.add(existing.id)
      if (!isLive) {
        console.log(`DRY-RUN deactivate design ${existing.uid}`)
      } else {
        await podService.updatePodDesigns({
          id: existing.id,
          status: "draft",
        })
      }
    }
  }

  // 6. Products + variants + USD prices + module links (batched graph read)
  const existingProductGraphs = await graphAllPaged<ProductGraph>(query, "product", [
    "id",
    "handle",
    "title",
    "description",
    "status",
    "thumbnail",
    "images.url",
    "categories.id",
    "sales_channels.id",
    "options.id",
    "options.title",
    "options.values.value",
    "variants.id",
    "variants.sku",
    "variants.title",
    "variants.metadata",
    "variants.options.value",
    "variants.options.option.title",
    "variants.prices.amount",
    "variants.prices.currency_code",
    "pod_template.id",
    "pod_template.handle",
    "pod_design.id",
    "pod_design.uid",
    "pod_design.source",
  ])

  const productByHandle = new Map<string, ProductGraph>()
  const productByDesignAndTemplate = new Map<string, ProductGraph>()
  for (const p of existingProductGraphs) {
    if (p.handle) {
      productByHandle.set(p.handle, p)
    }
    if (p.pod_design?.id && p.pod_template?.id) {
      productByDesignAndTemplate.set(`${p.pod_design.id}::${p.pod_template.id}`, p)
    }
  }

  const touchedProductIds = new Set<string>()

  for (const design of catalog.designs) {
    const designRow = designRowByUid.get(design.uid)
    const desiredImages = design.art_image_paths
      .map((p) => normalizeCatalogImageUrl(p))
      .filter(Boolean)
      .map((url) => ({ url }))
    const desiredThumbnail = desiredImages.length > 0 ? desiredImages[0].url : null

    for (const tplHandle of design.templates) {
      const tpl = templateDataByHandle.get(tplHandle)
      if (!tpl) {
        throw new Error(`Unknown template "${tplHandle}" on design "${design.uid}"`)
      }
      const tplRow = templateRowByHandle.get(tplHandle)
      const handle = buildProductHandle(design.uid, tpl.handle)
      const legacyHandle = `${design.uid}-${tpl.product_type}`
      const categoryId = categoryIdByPath.get(tpl.category_path)
      if (!categoryId) {
        throw new Error(`Category not found for path "${tpl.category_path}"`)
      }

      const combos = expandTemplateVariants(tpl.option_axes)
      let hasAvailableUsVariant = false
      let allPricesPositive = combos.length > 0

      const desiredVariants = combos.map((combo) => {
        const { amount, compareAt } = computeVariantPrice(tpl, design, combo)
        if (!Number.isFinite(amount) || amount <= 0) {
          allPricesPositive = false
        }
        const vKey = buildVariantKey(combo)
        const selectedUs = selectSupplySourceFromList(effectiveSupplySources, {
          templateHandle: tpl.handle,
          variantKey: vKey,
          destinationCountry: "US",
        })
        if (selectedUs) {
          hasAvailableUsVariant = true
        }
        const vTitle = tpl.option_axes.map((a) => combo[a.name]).join(" / ")
        const vSku = buildVariantSku(design.uid, tpl.handle, tpl.option_axes, combo)
        const vMeta = compareAt !== null ? { compare_at_price: compareAt } : null
        return {
          title: vTitle,
          sku: vSku,
          options: combo,
          variantKey: vKey,
          priceUsd: amount,
          metadata: vMeta,
        }
      })

      // Item 8: published only if design is ready, has art, >= 1 variant available for US, and every variant price > 0
      const isPublishable =
        design.status === "ready" &&
        design.art_image_paths.length > 0 &&
        hasAvailableUsVariant &&
        allPricesPositive
      const desiredStatus: "published" | "draft" = isPublishable ? "published" : "draft"

      // Item 1: match by new handle, or migrate existing row found by (design, template) link or legacy handle
      let existing = productByHandle.get(handle)
      if (!existing && designRow && tplRow) {
        existing = productByDesignAndTemplate.get(`${designRow.id}::${tplRow.id}`)
      }
      if (!existing && legacyHandle !== handle) {
        const legacyCandidate = productByHandle.get(legacyHandle)
        if (
          legacyCandidate &&
          (!legacyCandidate.pod_template?.handle ||
            legacyCandidate.pod_template.handle === tpl.handle)
        ) {
          existing = legacyCandidate
        }
      }

      let productId = existing?.id || `dry_prod_${handle}`
      let productWasCreated = false
      let productNeedsPublishAfterLinks = false

      const desiredTplId = tplRow?.id || `dry_tpl_${tplHandle}`
      const existingTplId = existing?.pod_template?.id || null
      const desiredDesignId = designRow?.id || `dry_des_${design.uid}`
      const existingDesignId = existing?.pod_design?.id || null
      const linksNeedChange =
        existingTplId !== desiredTplId || existingDesignId !== desiredDesignId

      if (!existing) {
        perEntity.products.created += 1
        productWasCreated = true
        // Item 13: ALWAYS create as draft first, then attach links, then publish last!
        if (isLive) {
          const { result } = await createProductsWorkflow(container).run({
            input: {
              products: [
                {
                  title: design.title,
                  handle,
                  description: design.pitch,
                  status: "draft",
                  thumbnail: desiredThumbnail ?? undefined,
                  images: desiredImages,
                  category_ids: [categoryId],
                  sales_channels: [{ id: defaultSalesChannel.id }],
                  options: tpl.option_axes.map((a) => ({
                    title: a.name,
                    values: [...a.values],
                  })),
                  variants: desiredVariants.map((v) => ({
                    title: v.title,
                    sku: v.sku,
                    options: v.options,
                    manage_inventory: false,
                    metadata: v.metadata ?? undefined,
                    prices: [{ amount: v.priceUsd, currency_code: "usd" }],
                  })),
                },
              ],
            },
          })
          productId = result[0].id
          changedProductIds.add(productId)
          if (desiredStatus === "published") {
            productNeedsPublishAfterLinks = true
          }
        }
      } else {
        touchedProductIds.add(existing.id)
        const existingImageUrls = (existing.images || []).map((img) => img.url)
        const desiredImageUrls = desiredImages.map((img) => img.url)
        const existingCatIds = (existing.categories || []).map((c) => c.id).sort()
        const existingScIds = (existing.sales_channels || []).map((sc) => sc.id)

        // Item 2: compare variants keyed by canonical variantKey (options), never truncated SKU
        const existingVariantSig = (existing.variants || [])
          .map((v) => {
            const usdPrice = (v.prices || []).find(
              (pr) => pr.currency_code.toLowerCase() === "usd"
            )
            const optMap: Record<string, string> = {}
            for (const ov of v.options || []) {
              if (ov.option?.title) optMap[ov.option.title] = ov.value
            }
            const compareAt =
              v.metadata && typeof v.metadata.compare_at_price === "number"
                ? v.metadata.compare_at_price
                : null
            return {
              variantKey: buildVariantKey(optMap),
              sku: v.sku || "",
              title: v.title,
              options: optMap,
              priceUsd: usdPrice ? Number(usdPrice.amount) : null,
              compareAt,
            }
          })
          .sort((a, b) => a.variantKey.localeCompare(b.variantKey))

        const desiredVariantSig = desiredVariants
          .map((v) => ({
            variantKey: v.variantKey,
            sku: v.sku,
            title: v.title,
            options: v.options,
            priceUsd: v.priceUsd,
            compareAt: v.metadata ? v.metadata.compare_at_price : null,
          }))
          .sort((a, b) => a.variantKey.localeCompare(b.variantKey))

        const changed =
          existing.handle !== handle ||
          existing.title !== design.title ||
          (existing.description || "") !== design.pitch ||
          existing.status !== desiredStatus ||
          (existing.thumbnail || null) !== desiredThumbnail ||
          !sameValue(existingImageUrls, desiredImageUrls) ||
          !sameValue(existingCatIds, [categoryId]) ||
          !existingScIds.includes(defaultSalesChannel.id) ||
          !sameValue(existingVariantSig, desiredVariantSig)

        if (changed) {
          perEntity.products.updated += 1
          changedProductIds.add(existing.id)
          if (isLive) {
            // Item 2: match existing variants by option values (variantKey), NOT by SKU
            const existingVariantByKey = new Map(
              (existing.variants || []).map((v) => [extractVariantKeyFromGraph(v), v])
            )
            // Item 13: if links still need to be created/updated, write as draft first and publish after links
            const preLinkStatus: "published" | "draft" = linksNeedChange
              ? "draft"
              : desiredStatus
            if (linksNeedChange && desiredStatus === "published") {
              productNeedsPublishAfterLinks = true
            }
            const syncProductOptions = async (phase: "add" | "prune") => {
              const svc = productService as unknown as {
                listProducts?: (
                  f: { id: string[] },
                  cfg?: { relations?: string[] }
                ) => Promise<
                  Array<{
                    id: string
                    options?: Array<{
                      id: string
                      title: string
                      values?: Array<{ id: string; value: string }>
                    }>
                  }>
                >
                listProductOptions?: (
                  f: { id: string },
                  cfg?: { relations?: string[] }
                ) => Promise<Array<{ id: string; values?: Array<{ id: string; value: string }> }>>
                updateProductOptions?: (
                  selector: { id: string },
                  data: { values: string[] }
                ) => Promise<unknown>
                updateProductOptionValuesOnProduct?: (
                  data: Array<{
                    product_id: string
                    product_option_id: string
                    add?: string[]
                    remove?: string[]
                  }>
                ) => Promise<unknown>
              }
              if (
                typeof svc.listProducts !== "function" ||
                typeof svc.listProductOptions !== "function" ||
                typeof svc.updateProductOptions !== "function" ||
                typeof svc.updateProductOptionValuesOnProduct !== "function"
              ) {
                return
              }
              const prods = await svc.listProducts(
                { id: [existing.id] },
                { relations: ["options.values"] }
              )
              const currentOpts = prods[0]?.options || []
              for (const axis of tpl.option_axes) {
                const opt = currentOpts.find((o) => o.title === axis.name)
                if (!opt) continue
                if (phase === "add") {
                  let fullOpt = (await svc.listProductOptions({ id: opt.id }, { relations: ["values"] }))[0]
                  const existingOptionVals = (fullOpt?.values || []).map((v) => v.value)
                  const unionVals = [...new Set([...existingOptionVals, ...axis.values])]
                  if (unionVals.length > existingOptionVals.length) {
                    await svc.updateProductOptions({ id: opt.id }, { values: unionVals })
                    fullOpt = (await svc.listProductOptions({ id: opt.id }, { relations: ["values"] }))[0]
                  }
                  const allowedIds = new Set((opt.values || []).map((v) => v.id))
                  const toAdd = (fullOpt?.values || [])
                    .filter((v) => axis.values.includes(v.value) && !allowedIds.has(v.id))
                    .map((v) => v.id)
                  if (toAdd.length > 0) {
                    await svc.updateProductOptionValuesOnProduct([
                      { product_id: existing.id, product_option_id: opt.id, add: toAdd },
                    ])
                  }
                } else {
                  const toRemove = (opt.values || [])
                    .filter((v) => !axis.values.includes(v.value))
                    .map((v) => v.id)
                  if (toRemove.length > 0) {
                    await svc.updateProductOptionValuesOnProduct([
                      { product_id: existing.id, product_option_id: opt.id, remove: toRemove },
                    ])
                  }
                  try {
                    await svc.updateProductOptions({ id: opt.id }, { values: [...axis.values] })
                  } catch {
                    // Non-fatal if option is shared with another product or historical order variant
                  }
                }
              }
            }
            await syncProductOptions("add")
            await updateProductsWorkflow(container).run({
              input: {
                selector: { id: existing.id },
                update: {
                  handle,
                  title: design.title,
                  description: design.pitch,
                  status: preLinkStatus,
                  thumbnail: desiredThumbnail ?? undefined,
                  images: desiredImages,
                  category_ids: [categoryId],
                  sales_channels: [{ id: defaultSalesChannel.id }],
                  variants: desiredVariants.map((v) => {
                    const prev = existingVariantByKey.get(v.variantKey)
                    return {
                      ...(prev ? { id: prev.id } : {}),
                      title: v.title,
                      sku: v.sku,
                      options: v.options,
                      manage_inventory: false,
                      metadata: v.metadata ?? {},
                      prices: [{ amount: v.priceUsd, currency_code: "usd" }],
                    }
                  }),
                },
              },
            })
            await syncProductOptions("prune")
          }
        } else {
          perEntity.products.unchanged += 1
        }
      }

      if (productWasCreated) {
        touchedProductIds.add(productId)
      }

      // Item 13: Create replacement links BEFORE dismissing any old link
      if (!existingTplId) {
        perEntity.links.created += 1
        changedProductIds.add(productId)
        if (isLive && tplRow) {
          await link.create({
            [Modules.PRODUCT]: { product_id: productId },
            [POD_MODULE]: { pod_template_id: tplRow.id },
          })
        }
      } else if (existingTplId !== desiredTplId) {
        perEntity.links.updated += 1
        changedProductIds.add(productId)
        if (isLive && tplRow) {
          await link.create({
            [Modules.PRODUCT]: { product_id: productId },
            [POD_MODULE]: { pod_template_id: tplRow.id },
          })
          await link.dismiss({
            [Modules.PRODUCT]: { product_id: productId },
            [POD_MODULE]: { pod_template_id: existingTplId },
          })
        }
      } else {
        perEntity.links.unchanged += 1
      }

      if (!existingDesignId) {
        perEntity.links.created += 1
        changedProductIds.add(productId)
        if (isLive && designRow) {
          await link.create({
            [Modules.PRODUCT]: { product_id: productId },
            [POD_MODULE]: { pod_design_id: designRow.id },
          })
        }
      } else if (existingDesignId !== desiredDesignId) {
        perEntity.links.updated += 1
        changedProductIds.add(productId)
        if (isLive && designRow) {
          await link.create({
            [Modules.PRODUCT]: { product_id: productId },
            [POD_MODULE]: { pod_design_id: designRow.id },
          })
          await link.dismiss({
            [Modules.PRODUCT]: { product_id: productId },
            [POD_MODULE]: { pod_design_id: existingDesignId },
          })
        }
      } else {
        perEntity.links.unchanged += 1
      }

      // Item 13: Publish ONLY as the final step after links exist
      if (isLive && productNeedsPublishAfterLinks) {
        await updateProductsWorkflow(container).run({
          input: {
            selector: { id: productId },
            update: { status: "published" },
          },
        })
      }
    }
  }

  // Item 14: Snapshot semantics for repo_seed products missing from data/ (preserve admin/bulk_import products)
  for (const existing of existingProductGraphs) {
    const designSource = existing.pod_design?.source || "repo_seed"
    if (designSource === "admin" || designSource === "bulk_import") {
      continue
    }
    if (!touchedProductIds.has(existing.id) && existing.status === "published") {
      perEntity.products.deactivated += 1
      changedProductIds.add(existing.id)
      if (!isLive) {
        console.log(`DRY-RUN unpublish product ${existing.handle} (${existing.id})`)
      } else {
        await updateProductsWorkflow(container).run({
          input: {
            selector: { id: existing.id },
            update: { status: "draft" },
          },
        })
      }
    }
  }

  // Item 22: Incremental search sync ONLY for products whose document inputs changed
  const syncedProductIds: string[] = []
  if (isLive) {
    const affectedIds = new Set<string>(changedProductIds)
    if (changedDesignIds.size > 0 || changedTemplateHandles.size > 0) {
      // Find existing products linked to any changed design or template handle
      for (const p of existingProductGraphs) {
        if (p.pod_design?.id && changedDesignIds.has(p.pod_design.id)) {
          affectedIds.add(p.id)
        }
        if (p.pod_template?.handle && changedTemplateHandles.has(p.pod_template.handle)) {
          affectedIds.add(p.id)
        }
      }
    }
    const idsToSync = [...affectedIds].filter((id) => !id.startsWith("dry_"))
    if (idsToSync.length > 0) {
      const syncRes = await syncProductsInSearch(container, idsToSync)
      logger.info(
        `Incremental search sync complete: targets=${idsToSync.length} indexed=${syncRes.indexed} removed=${syncRes.removed}`
      )
      syncedProductIds.push(...idsToSync)
    }
  }

  // Item 17: Print per-entity counters before final IMPORT: line
  const totals = emptyCounters()
  for (const [entityName, c] of Object.entries(perEntity)) {
    totals.created += c.created
    totals.updated += c.updated
    totals.unchanged += c.unchanged
    totals.deactivated += c.deactivated
    console.log(
      `IMPORT ${entityName}: created=${c.created} updated=${c.updated} unchanged=${c.unchanged} deactivated=${c.deactivated}`
    )
  }

  console.log(
    `IMPORT: created=${totals.created} updated=${totals.updated} unchanged=${totals.unchanged} deactivated=${totals.deactivated}`
  )

  return { totals, perEntity, syncedProductIds }
}

const STOREFRONT_CATALOG_TAGS = ["catalog", "listings", "products", "sitemap", "home", "reviews"]

export default async function catalogImport({ container }: ExecArgs) {
  const isLive = process.env.CATALOG_IMPORT_LIVE === "1"
  if (!isLive) {
    await runCatalogImport(container, { isLive: false })
    return
  }

  const pgConnection = container.resolve(
    ContainerRegistrationKeys.PG_CONNECTION
  ) as unknown as KnexConnectionLike

  await withImportAdvisoryLock(pgConnection, async () => {
    const { totals } = await runCatalogImport(container, { isLive: true })
    // Without this, shoppers keep seeing the old prices and names until the page cache expires.
    if (totals.created + totals.updated + totals.deactivated > 0) {
      const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
      const res = await revalidateStorefrontTags(STOREFRONT_CATALOG_TAGS, logger)
      console.log(`IMPORT storefront refresh: ${res.ok ? "done" : "not done, pages update within 5 minutes"}`)
    }
  })
}
