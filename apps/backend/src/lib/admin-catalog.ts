import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  createProductsWorkflow,
  updateProductsWorkflow,
} from "@medusajs/medusa/core-flows"
import { resolvePrintSpec, type PersonaliserConfig, type PrintArea } from "@pod-store/personalizer"
import { parse as parseCsvSync } from "csv-parse/sync"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { POD_MODULE } from "../modules/pod"
import type PodModuleService from "../modules/pod/service"
import {
  selectSupplySourceFromList,
  type SupplySourceCandidate,
} from "../modules/pod/supply-selection"
import {
  buildProductHandle,
  buildVariantKey,
  buildVariantSku,
  computeVariantPrice,
  expandTemplateVariants,
  resolveRepoDataDir,
  slugify,
  type DesignData,
  type OptionAxis,
  type TemplateData,
  type TemplatePricing,
} from "./catalog-data"
import { graphAllPaged, listAllPaged, type QueryGraphLike } from "./pagination"
import {
  type PersonaliserOverrides,
  resolvePersonaliserConfig,
} from "./personalizer-config"
import { syncProductsInSearch } from "./search-index"
import { revalidateStorefrontTags } from "./storefront-revalidate"

export const MAX_TITLE_LENGTH = 70
export const UID_RE = /^[a-z0-9][a-z0-9-]{1,62}$/
const SAFE_IMAGE_PATH_RE = /^(?:https?:\/\/[^\s"'<>]+|\/?(?:img|static)\/[A-Za-z0-9._/-]+)$/
const SAFE_PRINT_ART_RE = /^(?:print\/[A-Za-z0-9._/-]+|storage:[A-Za-z0-9._/-]+)$/

export interface PodTemplateRecord {
  id: string
  handle: string
  version: number
  name: string
  product_type: string
  category_path: string
  print_area: Record<string, unknown>
  personaliser_config: Record<string, unknown>
  option_axes: OptionAxis[]
  size_chart?: Record<string, unknown> | null
  gallery?: unknown
}

export interface AdminDesignInput {
  uid?: string
  title: string
  pitch: string
  templates: string[]
  tags?: {
    recipient?: string[]
    occasion?: string[]
    interest?: string[]
    style?: string[]
  }
  art_image_paths: string[]
  print_art?: Record<string, string> | null
  print_mode?: "art-and-text" | "text-only"
  sample_values?: Record<string, unknown> | null
  overrides?: Record<string, unknown> | null
  price_override?: number | null
  compare_at_price_override?: number | null
  external_ref?: string | null
  status?: "draft" | "ready"
  source?: "repo_seed" | "admin" | "bulk_import"
}

export interface NormalizedAdminDesign {
  uid: string
  title: string
  pitch: string
  templates: string[]
  tags: {
    recipient: string[]
    occasion: string[]
    interest: string[]
    style: string[]
  }
  art_image_paths: string[]
  print_art: Record<string, string> | null
  print_mode: "art-and-text" | "text-only"
  sample_values: Record<string, unknown> | null
  overrides: Record<string, unknown> | null
  price_override: number | null
  compare_at_price_override: number | null
  external_ref: string | null
  status: "draft" | "ready"
  source: "repo_seed" | "admin" | "bulk_import"
}

export interface DesignPublishabilityResult {
  publishable: boolean
  blockers: string[]
}

export interface TemplatePrintRequirement {
  widthPx: number
  heightPx: number
  dpi: number
  aspectRatio: number
}

export interface CatalogFacets {
  recipient: string[]
  occasion: string[]
  interest: string[]
  style: string[]
}

export function slugifyUid(input: string): string {
  const s = slugify(input).slice(0, 62).replace(/-+$/g, "")
  return s.length >= 2 ? s : `design-${s || "item"}`
}

export function loadBlockedTerms(dataDir = resolveRepoDataDir()): string[] {
  const filePath = join(dataDir, "blocked-terms.txt")
  if (!existsSync(filePath)) return []
  return readFileSync(filePath, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim().toLowerCase())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
}

export function findBlockedTerms(texts: string[], terms: string[]): string[] {
  if (terms.length === 0) return []
  const combined = texts.join(" ").toLowerCase()
  const matched: string[] = []
  for (const term of terms) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const re = new RegExp(`\\b${escaped}\\b`, "i")
    if (re.test(combined)) {
      matched.push(term)
    }
  }
  return matched
}

export function computeTemplatePrintRequirement(
  tpl: Pick<PodTemplateRecord, "print_area" | "personaliser_config">
): TemplatePrintRequirement | null {
  const pa = tpl.print_area as unknown as PrintArea | undefined
  if (!pa || typeof pa !== "object") return null
  try {
    const spec = resolvePrintSpec(
      tpl.personaliser_config as unknown as PersonaliserConfig,
      pa
    )
    return {
      widthPx: spec.widthPx,
      heightPx: spec.heightPx,
      dpi: Number(pa.dpi || spec.dpi || 300),
      aspectRatio: Number((spec.widthPx / Math.max(1, spec.heightPx)).toFixed(4)),
    }
  } catch {
    const w = Number((pa as { width_in?: number }).width_in || 0)
    const h = Number((pa as { height_in?: number }).height_in || 0)
    const dpi = Number((pa as { dpi?: number }).dpi || 300)
    if (w > 0 && h > 0 && dpi > 0) {
      const widthPx = Math.round(w * dpi)
      const heightPx = Math.round(h * dpi)
      return {
        widthPx,
        heightPx,
        dpi,
        aspectRatio: Number((widthPx / Math.max(1, heightPx)).toFixed(4)),
      }
    }
    return null
  }
}

export function loadTemplatePricingMap(dataDir = resolveRepoDataDir()): Map<string, TemplatePricing> {
  const map = new Map<string, TemplatePricing>()
  const templatesDir = join(dataDir, "templates")
  if (!existsSync(templatesDir)) return map
  for (const file of readdirSync(templatesDir)) {
    if (!file.endsWith(".json")) continue
    try {
      const parsed = JSON.parse(readFileSync(join(templatesDir, file), "utf8")) as {
        handle?: string
        pricing?: TemplatePricing
      }
      if (parsed.handle && parsed.pricing) {
        map.set(parsed.handle, parsed.pricing)
      }
    } catch {
      // ignore unreadable template files
    }
  }
  return map
}

function cleanStringArray(input: unknown): string[] {
  if (!Array.isArray(input)) return []
  return [...new Set(input.map((v) => String(v ?? "").trim()).filter(Boolean))]
}

export function loadCatalogFacets(dataDir = resolveRepoDataDir()): CatalogFacets {
  const empty: CatalogFacets = { recipient: [], occasion: [], interest: [], style: [] }
  const filePath = join(dataDir, "facets.json")
  if (!existsSync(filePath)) return empty
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Partial<
      Record<keyof CatalogFacets, unknown>
    >
    return {
      recipient: cleanStringArray(parsed.recipient),
      occasion: cleanStringArray(parsed.occasion),
      interest: cleanStringArray(parsed.interest),
      style: cleanStringArray(parsed.style),
    }
  } catch {
    return empty
  }
}

function normalizeImagePath(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ""
  if (trimmed.startsWith("/") || /^https?:\/\//i.test(trimmed)) return trimmed
  return `/${trimmed}`
}

export function validateAdminDesignInput(
  input: AdminDesignInput,
  templatesByHandle: Map<string, PodTemplateRecord>,
  blockedTerms: string[]
): { ok: true; value: NormalizedAdminDesign } | { ok: false; errors: string[] } {
  const errors: string[] = []

  const rawTitle = String(input.title ?? "").trim()
  if (!rawTitle) {
    errors.push("Title is required.")
  } else if (rawTitle.length > MAX_TITLE_LENGTH) {
    errors.push(`Title must be ${MAX_TITLE_LENGTH} characters or fewer (got ${rawTitle.length}).`)
  }

  const uid = input.uid?.trim() ? input.uid.trim().toLowerCase() : slugifyUid(rawTitle)
  if (!UID_RE.test(uid)) {
    errors.push("UID must be 2-63 lowercase letters, numbers, or hyphens.")
  }

  const pitch = String(input.pitch ?? "").trim()
  if (!pitch) {
    errors.push("Description / pitch is required.")
  }

  const templates = cleanStringArray(input.templates)
  if (templates.length === 0) {
    errors.push("Select at least one product template.")
  } else {
    for (const handle of templates) {
      if (!templatesByHandle.has(handle)) {
        errors.push(`Unknown template "${handle}".`)
      }
    }
  }

  const tags = {
    recipient: cleanStringArray(input.tags?.recipient),
    occasion: cleanStringArray(input.tags?.occasion),
    interest: cleanStringArray(input.tags?.interest),
    style: cleanStringArray(input.tags?.style),
  }

  const blocked = findBlockedTerms(
    [
      rawTitle,
      pitch,
      ...tags.recipient,
      ...tags.occasion,
      ...tags.interest,
      ...tags.style,
    ],
    blockedTerms
  )
  if (blocked.length > 0) {
    errors.push(`Blocked terms detected: ${blocked.join(", ")}.`)
  }

  const printMode: "art-and-text" | "text-only" =
    input.print_mode === "text-only" ? "text-only" : "art-and-text"

  const rawImages = cleanStringArray(input.art_image_paths)
  const artImagePaths: string[] = []
  for (const img of rawImages) {
    if (!SAFE_IMAGE_PATH_RE.test(img) || img.includes("..")) {
      errors.push(`Invalid mockup image path "${img}".`)
      continue
    }
    artImagePaths.push(normalizeImagePath(img))
  }

  let printArt: Record<string, string> | null = null
  if (input.print_art && typeof input.print_art === "object" && !Array.isArray(input.print_art)) {
    const cleanPrintArt: Record<string, string> = {}
    for (const [key, val] of Object.entries(input.print_art)) {
      const k = key.trim()
      const v = String(val ?? "").trim()
      if (!k || !v) continue
      if (!SAFE_PRINT_ART_RE.test(v) || v.includes("..")) {
        errors.push(`Invalid print_art path for "${k}": "${v}".`)
        continue
      }
      cleanPrintArt[k] = v
    }
    if (Object.keys(cleanPrintArt).length > 0) {
      printArt = cleanPrintArt
    }
  }

  let priceOverride: number | null = null
  if (input.price_override !== undefined && input.price_override !== null && input.price_override !== ("" as unknown as number)) {
    const n = Number(input.price_override)
    if (!Number.isFinite(n) || n <= 0) {
      errors.push("Price override must be greater than 0.")
    } else {
      priceOverride = Number(n.toFixed(2))
    }
  }

  let compareAtOverride: number | null = null
  if (
    input.compare_at_price_override !== undefined &&
    input.compare_at_price_override !== null &&
    input.compare_at_price_override !== ("" as unknown as number)
  ) {
    const n = Number(input.compare_at_price_override)
    if (!Number.isFinite(n) || n <= 0) {
      errors.push("Compare-at price must be greater than 0.")
    } else {
      compareAtOverride = Number(n.toFixed(2))
    }
  }

  if (priceOverride !== null && compareAtOverride !== null && compareAtOverride <= priceOverride) {
    errors.push("Compare-at price must be greater than selling price.")
  }

  const overrides =
    input.overrides && typeof input.overrides === "object" && !Array.isArray(input.overrides)
      ? (input.overrides as Record<string, unknown>)
      : null

  if (overrides) {
    for (const handle of templates) {
      const tpl = templatesByHandle.get(handle)
      if (!tpl) continue
      try {
        resolvePersonaliserConfig(
          tpl.personaliser_config,
          overrides as PersonaliserOverrides,
          tpl.handle,
          tpl.version
        )
      } catch (err) {
        errors.push(
          `Invalid personalizer overrides for template "${handle}": ${
            err instanceof Error ? err.message : String(err)
          }`
        )
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors }
  }

  const status: "draft" | "ready" = input.status === "ready" ? "ready" : "draft"
  const source: "repo_seed" | "admin" | "bulk_import" =
    input.source === "repo_seed" || input.source === "bulk_import" ? input.source : "admin"

  return {
    ok: true,
    value: {
      uid,
      title: rawTitle,
      pitch,
      templates,
      tags,
      art_image_paths: artImagePaths,
      print_art: printArt,
      print_mode: printMode,
      sample_values:
        input.sample_values && typeof input.sample_values === "object"
          ? input.sample_values
          : null,
      overrides,
      price_override: priceOverride,
      compare_at_price_override: compareAtOverride,
      external_ref: input.external_ref?.trim() || null,
      status,
      source,
    },
  }
}

export function evaluateDesignPublishability(
  design: {
    art_image_paths: string[]
    print_art?: Record<string, string> | null
    print_mode?: "art-and-text" | "text-only"
    price_override?: number | null
  },
  selectedTemplates: PodTemplateRecord[],
  supplySources: SupplySourceCandidate[],
  pricingMap: Map<string, TemplatePricing>
): DesignPublishabilityResult {
  const blockers: string[] = []

  if (!Array.isArray(design.art_image_paths) || design.art_image_paths.length === 0) {
    blockers.push("At least one mockup image is required before publishing.")
  }

  if (selectedTemplates.length === 0) {
    blockers.push("Select at least one product template.")
  }

  const printMode = design.print_mode === "text-only" ? "text-only" : "art-and-text"
  const printArt = design.print_art || {}

  for (const tpl of selectedTemplates) {
    if (printMode === "art-and-text") {
      const hasTemplateArt = Boolean(printArt[tpl.handle]?.trim() || printArt.default?.trim())
      if (!hasTemplateArt) {
        blockers.push(`Missing 300 DPI PNG print file for template "${tpl.handle}".`)
      }
    }

    const combos = expandTemplateVariants(tpl.option_axes || [])
    if (combos.length === 0) {
      blockers.push(`Template "${tpl.handle}" has no variant options.`)
      continue
    }

    let hasUsSupply = false
    let allPricesPositive = true
    const tplPricing = pricingMap.get(tpl.handle) ?? { currency: "USD", base_price: 0 }
    const designForPricing: DesignData = {
      uid: "check",
      title: "check",
      pitch: "check",
      templates: [tpl.handle],
      price: design.price_override ?? null,
      compare_at_price: null,
      tags: { recipient: [], occasion: [], interest: [], style: [] },
      art_image_paths: [],
      sample_values: null,
      overrides: null,
      status: "ready",
    }
    const tplForPricing: TemplateData = {
      handle: tpl.handle,
      version: tpl.version,
      name: tpl.name,
      product_type: tpl.product_type,
      category_path: tpl.category_path,
      print_area: tpl.print_area,
      option_axes: tpl.option_axes || [],
      pricing: tplPricing,
      size_chart: tpl.size_chart ?? null,
      personaliser_config: tpl.personaliser_config,
    }

    for (const combo of combos) {
      const vKey = buildVariantKey(combo)
      const supply = selectSupplySourceFromList(supplySources, {
        templateHandle: tpl.handle,
        variantKey: vKey,
        destinationCountry: "US",
      })
      if (supply) hasUsSupply = true
      const { amount } = computeVariantPrice(tplForPricing, designForPricing, combo)
      if (!Number.isFinite(amount) || amount <= 0) {
        allPricesPositive = false
      }
    }

    if (!hasUsSupply) {
      blockers.push(`Template "${tpl.handle}" has no active US supply source.`)
    }
    if (!allPricesPositive) {
      blockers.push(
        `Template "${tpl.handle}" has variants without a positive price. Set a price override.`
      )
    }
  }

  return {
    publishable: blockers.length === 0,
    blockers,
  }
}

export interface SyncedProductSummary {
  id: string
  handle: string
  status: string
  template_handle: string
}

/**
 * Synchronizes a PodDesign record to Medusa Product + Variants + Links + Meilisearch + Storefront cache.
 */
export async function syncAdminDesignToProducts(
  container: Pick<MedusaContainer, "resolve">,
  designId: string,
  templateHandles: string[]
): Promise<{ products: SyncedProductSummary[] }> {
  const podService = container.resolve(POD_MODULE) as PodModuleService
  const salesChannelService = container.resolve(Modules.SALES_CHANNEL)
  const productCategoryService = container.resolve(Modules.PRODUCT)
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
  const link = container.resolve(ContainerRegistrationKeys.LINK) as {
    create: (def: Record<string, Record<string, string>>) => Promise<unknown>
    dismiss: (def: Record<string, Record<string, string>>) => Promise<unknown>
  }

  const designRows = await podService.listPodDesigns({ id: designId }, { take: 1 })
  const design = designRows[0]
  if (!design) {
    throw new Error(`PodDesign "${designId}" not found.`)
  }

  const allTemplates = (await listAllPaged((skip, take) =>
    podService.listPodTemplates({}, { skip, take })
  )) as unknown as PodTemplateRecord[]
  const templatesByHandle = new Map(allTemplates.map((t) => [t.handle, t]))

  const supplySources = await podService.listAllSupplySourcesForTemplates(templateHandles)
  const pricingMap = loadTemplatePricingMap()

  const salesChannels = await salesChannelService.listSalesChannels({
    name: "Default Sales Channel",
  })
  const defaultSalesChannel = salesChannels[0]
  if (!defaultSalesChannel) {
    throw new Error("Default Sales Channel not found. Run seed:base first.")
  }

  const existingCategories = await listAllPaged((skip, take) =>
    productCategoryService.listProductCategories({}, { skip, take })
  )
  const categoryIdByHandle = new Map(
    existingCategories.map((c: { id: string; handle: string }) => [c.handle, c.id])
  )

  const existingProducts = await graphAllPaged<{
    id: string
    handle: string
    status: string
    variants?: Array<{
      id: string
      options?: Array<{ value: string; option?: { title: string } }>
    }>
    pod_template?: { id: string; handle: string } | null
    pod_design?: { id: string; uid: string } | null
  }>(query, "product", [
    "id",
    "handle",
    "status",
    "variants.id",
    "variants.options.value",
    "variants.options.option.title",
    "pod_template.id",
    "pod_template.handle",
    "pod_design.id",
    "pod_design.uid",
  ])

  const existingForDesign = existingProducts.filter((p) => p.pod_design?.id === design.id)
  const byHandle = new Map(existingProducts.map((p) => [p.handle, p]))

  const artImagePaths = Array.isArray(design.art_image_paths)
    ? (design.art_image_paths as unknown as string[]).map(normalizeImagePath).filter(Boolean)
    : []
  const desiredImages = artImagePaths.map((url) => ({ url }))
  const desiredThumbnail = desiredImages[0]?.url

  const selectedTemplates = templateHandles
    .map((h) => templatesByHandle.get(h))
    .filter((t): t is PodTemplateRecord => Boolean(t))

  const publishCheck = evaluateDesignPublishability(
    {
      art_image_paths: artImagePaths,
      print_art: (design.print_art as Record<string, string> | null) ?? null,
      print_mode: (design.print_mode as "art-and-text" | "text-only") || "art-and-text",
      price_override:
        design.price_override !== null && design.price_override !== undefined
          ? Number(design.price_override)
          : null,
    },
    selectedTemplates,
    supplySources,
    pricingMap
  )

  const desiredStatus: "published" | "draft" =
    design.status === "ready" && publishCheck.publishable ? "published" : "draft"

  const changedProductIds: string[] = []
  const resultProducts: SyncedProductSummary[] = []
  const activeHandles = new Set<string>()

  for (const tpl of selectedTemplates) {
    const handle = buildProductHandle(design.uid, tpl.handle)
    activeHandles.add(handle)
    const categorySlug = tpl.category_path.split("/").filter(Boolean).pop() || tpl.product_type
    const categoryId = categoryIdByHandle.get(categorySlug) ?? categoryIdByHandle.get(tpl.product_type)

    const combos = expandTemplateVariants(tpl.option_axes || [])
    const tplPricing = pricingMap.get(tpl.handle) ?? { currency: "USD", base_price: 24.95 }
    const designForPricing: DesignData = {
      uid: design.uid,
      title: design.title,
      pitch: design.pitch,
      templates: [tpl.handle],
      price:
        design.price_override !== null && design.price_override !== undefined
          ? Number(design.price_override)
          : null,
      compare_at_price:
        design.compare_at_price_override !== null && design.compare_at_price_override !== undefined
          ? Number(design.compare_at_price_override)
          : null,
      tags: (design.tags as unknown as DesignData["tags"]) ?? {
        recipient: [],
        occasion: [],
        interest: [],
        style: [],
      },
      art_image_paths: artImagePaths,
      sample_values: (design.sample_values as Record<string, unknown> | null) ?? null,
      overrides: (design.overrides as Record<string, unknown> | null) ?? null,
      status: design.status as "draft" | "ready",
    }
    const tplForPricing: TemplateData = {
      handle: tpl.handle,
      version: tpl.version,
      name: tpl.name,
      product_type: tpl.product_type,
      category_path: tpl.category_path,
      print_area: tpl.print_area,
      option_axes: tpl.option_axes || [],
      pricing: tplPricing,
      size_chart: tpl.size_chart ?? null,
      personaliser_config: tpl.personaliser_config,
    }

    const desiredVariants = combos.map((combo) => {
      const { amount, compareAt } = computeVariantPrice(tplForPricing, designForPricing, combo)
      const safeAmount = Number.isFinite(amount) && amount > 0 ? amount : 24.95
      const vKey = buildVariantKey(combo)
      const vTitle = (tpl.option_axes || []).map((a) => combo[a.name]).join(" / ")
      const vSku = buildVariantSku(design.uid, tpl.handle, tpl.option_axes || [], combo)
      return {
        title: vTitle || "Default",
        sku: vSku,
        options: combo,
        variantKey: vKey,
        priceUsd: safeAmount,
        metadata: compareAt !== null ? { compare_at_price: compareAt } : null,
      }
    })

    const existing =
      existingForDesign.find((p) => p.pod_template?.id === tpl.id) ?? byHandle.get(handle)

    let productId: string
    if (!existing) {
      const { result } = await createProductsWorkflow(container as MedusaContainer).run({
        input: {
          products: [
            {
              title: design.title,
              handle,
              description: design.pitch,
              status: "draft",
              thumbnail: desiredThumbnail,
              images: desiredImages,
              ...(categoryId ? { category_ids: [categoryId] } : {}),
              sales_channels: [{ id: defaultSalesChannel.id }],
              options: (tpl.option_axes || []).map((a) => ({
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
      await link.create({
        [Modules.PRODUCT]: { product_id: productId },
        [POD_MODULE]: { pod_template_id: tpl.id },
      })
      await link.create({
        [Modules.PRODUCT]: { product_id: productId },
        [POD_MODULE]: { pod_design_id: design.id },
      })
      if (desiredStatus === "published") {
        await updateProductsWorkflow(container as MedusaContainer).run({
          input: { selector: { id: productId }, update: { status: "published" } },
        })
      }
    } else {
      productId = existing.id
      const existingVariantByKey = new Map(
        (existing.variants || []).map((v) => {
          const optMap: Record<string, string> = {}
          for (const ov of v.options || []) {
            if (ov.option?.title) optMap[ov.option.title] = ov.value
          }
          return [buildVariantKey(optMap), v]
        })
      )
      await updateProductsWorkflow(container as MedusaContainer).run({
        input: {
          selector: { id: productId },
          update: {
            handle,
            title: design.title,
            description: design.pitch,
            status: desiredStatus,
            thumbnail: desiredThumbnail,
            images: desiredImages,
            ...(categoryId ? { category_ids: [categoryId] } : {}),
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
      if (!existing.pod_template?.id) {
        await link.create({
          [Modules.PRODUCT]: { product_id: productId },
          [POD_MODULE]: { pod_template_id: tpl.id },
        })
      }
      if (!existing.pod_design?.id) {
        await link.create({
          [Modules.PRODUCT]: { product_id: productId },
          [POD_MODULE]: { pod_design_id: design.id },
        })
      }
    }

    changedProductIds.push(productId)
    resultProducts.push({
      id: productId,
      handle,
      status: desiredStatus,
      template_handle: tpl.handle,
    })
  }

  for (const prev of existingForDesign) {
    if (!activeHandles.has(prev.handle) && prev.status === "published") {
      await updateProductsWorkflow(container as MedusaContainer).run({
        input: { selector: { id: prev.id }, update: { status: "draft" } },
      })
      changedProductIds.push(prev.id)
    }
  }

  if (changedProductIds.length > 0) {
    await syncProductsInSearch(container as MedusaContainer, changedProductIds)
    await revalidateStorefrontTags([
      "catalog",
      "listings",
      "products",
      "sitemap",
      "home",
      "reviews",
    ])
  }

  return { products: resultProducts }
}

export interface BulkImportRowResult {
  row_number: number
  uid: string
  title: string
  ok: boolean
  errors: string[]
  warnings: string[]
  normalized: NormalizedAdminDesign | null
}

export interface BulkImportParseResult {
  total: number
  valid_count: number
  error_count: number
  rows: BulkImportRowResult[]
}

function splitListField(raw: unknown): string[] {
  if (Array.isArray(raw)) return cleanStringArray(raw)
  if (typeof raw !== "string") return []
  return cleanStringArray(raw.split(/[|,;]/))
}

export function parseBulkCatalogPayload(params: {
  format: "csv" | "json"
  content: string
  templatesByHandle: Map<string, PodTemplateRecord>
  blockedTerms: string[]
  printArtByKey?: Record<string, string>
}): BulkImportParseResult {
  let rawRows: Array<Record<string, unknown>>
  if (params.format === "json") {
    const parsed = JSON.parse(params.content) as unknown
    if (!Array.isArray(parsed)) {
      throw new Error("JSON bulk import payload must be an array of design objects.")
    }
    rawRows = parsed as Array<Record<string, unknown>>
  } else {
    rawRows = parseCsvSync(params.content, {
      columns: true,
      skip_empty_lines: true,
      trim: true,
    }) as Array<Record<string, unknown>>
  }

  const artMap = params.printArtByKey || {}
  const rows: BulkImportRowResult[] = []
  let validCount = 0

  rawRows.forEach((raw, idx) => {
    const rowNum = idx + 1
    const title = String(raw.title ?? "").trim()
    const rawUid = typeof raw.uid === "string" ? raw.uid.trim() : ""
    const uid = rawUid ? rawUid.toLowerCase() : title ? slugifyUid(title) : ""
    const templates = splitListField(raw.templates)

    const printArt: Record<string, string> =
      raw.print_art && typeof raw.print_art === "object" && !Array.isArray(raw.print_art)
        ? { ...(raw.print_art as Record<string, string>) }
        : {}

    if (typeof raw.print_art === "string" && raw.print_art.trim()) {
      for (const t of templates) {
        printArt[t] = raw.print_art.trim()
      }
    }

    for (const t of templates) {
      const pairKey = `${uid}__${t}`
      if (!printArt[t]) {
        if (artMap[pairKey]) printArt[t] = artMap[pairKey]
        else if (artMap[uid]) printArt[t] = artMap[uid]
      }
    }

    const tagsObj =
      raw.tags && typeof raw.tags === "object" && !Array.isArray(raw.tags)
        ? (raw.tags as AdminDesignInput["tags"])
        : {
            recipient: splitListField(raw.recipient),
            occasion: splitListField(raw.occasion),
            interest: splitListField(raw.interest),
            style: splitListField(raw.style),
          }

    const candidate: AdminDesignInput = {
      uid,
      title,
      pitch: String(raw.pitch ?? "").trim(),
      templates,
      tags: tagsObj,
      art_image_paths: splitListField(raw.mockup_urls ?? raw.art_image_paths),
      print_art: Object.keys(printArt).length > 0 ? printArt : null,
      print_mode: raw.print_mode === "text-only" ? "text-only" : "art-and-text",
      price_override:
        raw.price !== undefined && raw.price !== ""
          ? Number(raw.price)
          : raw.price_override !== undefined && raw.price_override !== ""
            ? Number(raw.price_override)
            : null,
      compare_at_price_override:
        raw.compare_at_price !== undefined && raw.compare_at_price !== ""
          ? Number(raw.compare_at_price)
          : raw.compare_at_price_override !== undefined && raw.compare_at_price_override !== ""
            ? Number(raw.compare_at_price_override)
            : null,
      external_ref:
        typeof raw.external_ref === "string" ? raw.external_ref.trim() || null : null,
      status: "draft",
      source: "bulk_import",
    }

    const validated = validateAdminDesignInput(
      candidate,
      params.templatesByHandle,
      params.blockedTerms
    )

    const warnings: string[] = []
    if (validated.ok) {
      validCount += 1
      if (validated.value.art_image_paths.length === 0) {
        warnings.push("No mockup image attached yet; imported as Draft.")
      }
      if (validated.value.print_mode === "art-and-text" && !validated.value.print_art) {
        warnings.push("No 300 DPI PNG attached yet; attach before publishing.")
      }
      rows.push({
        row_number: rowNum,
        uid: validated.value.uid,
        title: validated.value.title,
        ok: true,
        errors: [],
        warnings,
        normalized: validated.value,
      })
    } else {
      rows.push({
        row_number: rowNum,
        uid: uid || `row-${rowNum}`,
        title,
        ok: false,
        errors: validated.errors,
        warnings,
        normalized: null,
      })
    }
  })

  return {
    total: rows.length,
    valid_count: validCount,
    error_count: rows.length - validCount,
    rows,
  }
}
