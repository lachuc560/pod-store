import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { MedusaRequest, MedusaResponse, MedusaStoreRequest } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { computeConfigFingerprint } from "@pod-store/personalizer"
import { buildVariantKey, resolveRepoDataDir } from "../../../../../lib/catalog-data"
import { computeDeliveryEstimate, type DeliveryEstimate } from "../../../../../lib/delivery-estimate"
import { graphAllPaged, type QueryGraphLike } from "../../../../../lib/pagination"
import {
  isPayPalConfigured,
  isStripeConfigured,
  isStripeWalletsEnabled,
  listEnabledPaymentProviders,
} from "../../../../../lib/payment-config"
import { getQuantityBreaksForProductType } from "../../../../../lib/quantity-breaks"
import { computeLiveBadgeForProduct } from "../../../../../lib/search-index"
import type { ProductBadge } from "../../../../../lib/product-badges"
import {
  type PersonaliserConfig,
  type PersonaliserOverrides,
  resolvePersonaliserConfig,
} from "../../../../../lib/personalizer-config"
import { POD_MODULE } from "../../../../../modules/pod"
import type PodModuleService from "../../../../../modules/pod/service"
import { ANALYTICS_MODULE } from "../../../../../modules/analytics"
import type AnalyticsModuleService from "../../../../../modules/analytics/service"
import { REVIEWS_MODULE } from "../../../../../modules/reviews"
import type ReviewsModuleService from "../../../../../modules/reviews/service"
import {
  selectSupplySourceFromList,
  type SupplySourceCandidate,
} from "../../../../../modules/pod/supply-selection"

interface ProductDetailGraph {
  id: string
  handle: string
  title: string
  description?: string | null
  status: string
  thumbnail?: string | null
  created_at?: string | Date
  sales_channels?: Array<{ id: string }>
  images?: Array<{ id?: string; url: string }>
  categories?: Array<{ id: string; name: string; handle: string }>
  options?: Array<{ id: string; title: string; values?: Array<{ value: string }> }>
  variants?: Array<{
    id: string
    title: string
    sku?: string | null
    metadata?: Record<string, unknown> | null
    options?: Array<{ value: string; option?: { title: string } }>
    prices?: Array<{ amount: number; currency_code: string }>
  }>
  pod_template?: {
    id: string
    handle: string
    version: number
    name: string
    product_type: string
    category_path: string
    print_area: Record<string, unknown>
    personaliser_config: PersonaliserConfig
    option_axes: Array<{ name: string; values: string[] }>
    size_chart: Record<string, unknown> | null
    gallery?: unknown
  } | null
  pod_design?: {
    id: string
    uid: string
    title: string
    pitch: string
    tags: {
      recipient: string[]
      occasion: string[]
      interest: string[]
      style: string[]
    }
    art_image_paths: string[]
    sample_values: Record<string, unknown> | null
    overrides: PersonaliserOverrides | null
    status: string
    demo?: boolean
  } | null
}

interface SiblingGraphRow {
  id: string
  status?: string
  products?: Array<{
    id: string
    handle: string
    title: string
    status: string
    thumbnail?: string | null
    sales_channels?: Array<{ id: string }>
    pod_template?: {
      product_type: string
      name: string
      handle: string
    } | null
    variants?: Array<{
      prices?: Array<{ amount: number; currency_code: string }>
    }>
  }>
}

function extractMinUsdPrice(
  variants?: Array<{ prices?: Array<{ amount: number; currency_code: string }> }>
): number | null {
  let min = Number.POSITIVE_INFINITY
  for (const v of variants || []) {
    const usd = (v.prices || []).find((p) => p.currency_code.toLowerCase() === "usd")
    if (usd && Number(usd.amount) > 0 && Number(usd.amount) < min) {
      min = Number(usd.amount)
    }
  }
  return Number.isFinite(min) ? Number(min.toFixed(2)) : null
}

function isInAllowedSalesChannels(
  productSalesChannels: Array<{ id: string }> | undefined,
  allowedChannelIds: string[] | undefined
): boolean {
  if (!allowedChannelIds) return true
  if (allowedChannelIds.length === 0) return false
  const allowed = new Set(allowedChannelIds)
  return (productSalesChannels || []).some((sc) => allowed.has(sc.id))
}

async function resolveDestinationCountry(req: MedusaRequest): Promise<string> {
  const rawCountry =
    typeof req.query?.country === "string"
      ? req.query.country.trim().toUpperCase()
      : Array.isArray(req.query?.country)
        ? String(req.query.country[0] ?? "").trim().toUpperCase()
        : ""

  if (/^[A-Z]{2}$/.test(rawCountry)) {
    return rawCountry
  }

  const regionId =
    typeof req.query?.region_id === "string" ? req.query.region_id.trim() : ""
  if (regionId) {
    try {
      const regionService = req.scope.resolve(Modules.REGION) as {
        retrieveRegion(
          id: string,
          config?: { relations?: string[] }
        ): Promise<{ countries?: Array<{ iso_2?: string }> }>
      }
      const region = await regionService.retrieveRegion(regionId, {
        relations: ["countries"],
      })
      const iso = region?.countries?.[0]?.iso_2?.trim().toUpperCase()
      if (iso && /^[A-Z]{2}$/.test(iso)) {
        return iso
      }
    } catch {
      // Fallback to US if region cannot be resolved
    }
  }

  return "US"
}

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const handle = String(req.params?.handle || "").trim()
  if (!handle) {
    res.status(400).json({ error: "Product handle is required" })
    return
  }

  const storeReq = req as MedusaStoreRequest
  const allowedChannelIds = storeReq.publishable_key_context?.sales_channel_ids

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
  const podService = req.scope.resolve<PodModuleService>(POD_MODULE)

  const rows = await graphAllPaged<ProductDetailGraph>(
    query,
    "product",
    [
      "id",
      "handle",
      "title",
      "description",
      "status",
      "thumbnail",
      "created_at",
      "sales_channels.id",
      "images.id",
      "images.url",
      "categories.id",
      "categories.name",
      "categories.handle",
      "options.id",
      "options.title",
      "options.values.value",
      "variants.id",
      "variants.title",
      "variants.sku",
      "variants.metadata",
      "variants.options.value",
      "variants.options.option.title",
      "variants.prices.amount",
      "variants.prices.currency_code",
      "pod_template.*",
      "pod_design.*",
    ],
    { handle }
  )

  const product = rows[0]
  const template = product?.pod_template || null
  const design = product?.pod_design || null

  // Item 8, 30 & B01: 404 if missing, draft, missing template/design link, design not ready,
  // demo design when DEMO_CATALOG !== "1", or outside publishable key's sales channels
  const allowDemo = process.env.DEMO_CATALOG === "1"
  if (
    !product ||
    product.status !== "published" ||
    !template ||
    !design ||
    design.status !== "ready" ||
    (Boolean(design.demo) && !allowDemo) ||
    !isInAllowedSalesChannels(product.sales_channels, allowedChannelIds)
  ) {
    res.status(404).json({ error: `Product "${handle}" not found` })
    return
  }

  const destinationCountry = await resolveDestinationCountry(req)
  const resolvedPersonaliserConfig = resolvePersonaliserConfig(
    template.personaliser_config,
    design.overrides,
    template.handle,
    template.version
  )

  // Item 6 & 12: Load supply sources for this template using paginated service method
  const templateSources: SupplySourceCandidate[] =
    await podService.listAllSupplySourcesForTemplates([template.handle])

  const shipFromSet = new Set<string>()
  let prodMin = Number.POSITIVE_INFINITY
  let prodMax = Number.NEGATIVE_INFINITY
  let anyPlaceholder = false

  const variants = (product.variants || []).map((v) => {
    const optionMap: Record<string, string> = {}
    for (const ov of v.options || []) {
      if (ov.option?.title) {
        optionMap[ov.option.title] = ov.value
      }
    }
    const vKey = buildVariantKey(optionMap)
    const selectedSource = selectSupplySourceFromList(templateSources, {
      templateHandle: template.handle,
      variantKey: vKey,
      destinationCountry,
    })

    const usd = (v.prices || []).find((p) => p.currency_code.toLowerCase() === "usd")
    const rawPrice = usd ? Number(usd.amount) : Number.NaN
    const price =
      Number.isFinite(rawPrice) && rawPrice > 0 ? Number(rawPrice.toFixed(2)) : null
    const rawCmp = v.metadata?.compare_at_price
    const compareAtPrice =
      typeof rawCmp === "number" && price !== null && rawCmp > price ? rawCmp : null

    const available = Boolean(selectedSource && price !== null && price > 0)
    if (available && selectedSource) {
      shipFromSet.add(selectedSource.ship_from_country)
      if (selectedSource.production_days_min < prodMin) {
        prodMin = selectedSource.production_days_min
      }
      if (selectedSource.production_days_max > prodMax) {
        prodMax = selectedSource.production_days_max
      }
      if (selectedSource.placeholder) {
        anyPlaceholder = true
      }
    }

    const variantDelivery: DeliveryEstimate | null =
      available && selectedSource
        ? computeDeliveryEstimate({
            shipFrom: selectedSource.ship_from_country,
            destinationCountry,
            productionDaysMin: selectedSource.production_days_min,
            productionDaysMax: selectedSource.production_days_max,
            sourcePlaceholder: selectedSource.placeholder,
          })
        : null

    return {
      id: v.id,
      title: v.title,
      sku: v.sku || null,
      options: optionMap,
      price,
      currency: "USD",
      ...(compareAtPrice !== null ? { compare_at_price: compareAtPrice } : {}),
      available,
      ship_from: available && selectedSource ? selectedSource.ship_from_country : null,
      production_days_min:
        available && selectedSource ? selectedSource.production_days_min : null,
      production_days_max:
        available && selectedSource ? selectedSource.production_days_max : null,
      placeholder: available && selectedSource ? selectedSource.placeholder : false,
      delivery_estimate: variantDelivery,
    }
  })

  // Find "same design on" siblings with the exact same publishability & sales-channel rules
  const siblingRows = await graphAllPaged<SiblingGraphRow>(
    query,
    "pod_design",
    [
      "id",
      "status",
      "products.id",
      "products.handle",
      "products.title",
      "products.status",
      "products.thumbnail",
      "products.sales_channels.id",
      "products.pod_template.product_type",
      "products.pod_template.name",
      "products.pod_template.handle",
      "products.variants.prices.amount",
      "products.variants.prices.currency_code",
    ],
    { id: design.id }
  )

  const siblingRow = siblingRows[0]
  const siblings = (siblingRow?.products || [])
    .filter(
      (p) =>
        p.status === "published" &&
        p.id !== product.id &&
        Boolean(p.pod_template?.handle) &&
        isInAllowedSalesChannels(p.sales_channels, allowedChannelIds)
    )
    .map((p) => ({
      id: p.id,
      handle: p.handle,
      title: p.title,
      product_type: p.pod_template?.product_type || null,
      template_name: p.pod_template?.name || null,
      thumbnail: p.thumbnail || null,
      price_min: extractMinUsdPrice(p.variants),
    }))

  const shipFromList = [...shipFromSet].sort()
  const firstAvailableDelivery =
    variants.find((v) => v.available && v.delivery_estimate)?.delivery_estimate ?? null
  const shipping =
    shipFromList.length > 0
      ? {
          country: destinationCountry,
          ship_from: shipFromList,
          production_days_min: Number.isFinite(prodMin) ? prodMin : null,
          production_days_max: Number.isFinite(prodMax) ? prodMax : null,
          placeholder: anyPlaceholder,
        }
      : null

  const personaliserFingerprint = resolvedPersonaliserConfig
    ? computeConfigFingerprint(resolvedPersonaliserConfig)
    : null

  let rating: number | null = null
  let reviewCount = 0
  let realRating: number | null = null
  let realReviewCount = 0
  try {
    const reviewsService = req.scope.resolve<ReviewsModuleService>(REVIEWS_MODULE)
    const [reviewSummary, realSummary] = await Promise.all([
      reviewsService.getApprovedSummaryForProduct({ product_id: product.id }),
      reviewsService.getApprovedSummaryForProduct(
        { product_id: product.id },
        { includeDemo: false, verifiedOnly: true }
      ),
    ])
    rating = reviewSummary.count > 0 ? reviewSummary.average : null
    reviewCount = reviewSummary.count
    realRating = realSummary.count > 0 ? realSummary.average : null
    realReviewCount = realSummary.count
  } catch {
    rating = null
    reviewCount = 0
    realRating = null
    realReviewCount = 0
  }

  let counters: { in_carts_24h: number; threshold: number; visible: boolean } = {
    in_carts_24h: 0,
    threshold: 3,
    visible: false,
  }
  try {
    const analyticsService = req.scope.resolve<AnalyticsModuleService>(ANALYTICS_MODULE)
    counters = await analyticsService.getProductCartCounter({
      product_id: product.id,
    })
  } catch {
    // Keep zero counter if analytics service is unavailable
  }

  let badge: ProductBadge | null = null
  try {
    badge = await computeLiveBadgeForProduct(req.scope, {
      id: product.id,
      product_type: template.product_type,
      demo: Boolean(design.demo),
      created_at: product.created_at ?? null,
      occasion: Array.isArray(design.tags?.occasion) ? design.tags.occasion : [],
    })
  } catch {
    badge = null
  }

  const rawGallery = template.gallery
  const galleryItems: Array<{ url: string; alt: string; kind: string }> = []
  const rawGalleryList = Array.isArray(rawGallery)
    ? rawGallery
    : rawGallery &&
        typeof rawGallery === "object" &&
        Array.isArray((rawGallery as { items?: unknown }).items)
      ? (rawGallery as { items: unknown[] }).items
      : []
  for (const item of rawGalleryList) {
    if (!item || typeof item !== "object") continue
    const rec = item as Record<string, unknown>
    const url = typeof rec.url === "string" ? rec.url.trim() : ""
    const alt = typeof rec.alt === "string" ? rec.alt.trim() : ""
    if (!url || !alt) continue
    galleryItems.push({
      url: url.startsWith("/") || /^https?:\/\//i.test(url) ? url : `/${url}`,
      alt,
      kind: typeof rec.kind === "string" && rec.kind.trim() ? rec.kind.trim() : "detail",
    })
  }

  const quantityBreaks = getQuantityBreaksForProductType(template.product_type)
  const enabledPaymentMethods = listEnabledPaymentProviders(process.env)
  const stripeConfigured = isStripeConfigured(process.env)
  const paypalConfigured = isPayPalConfigured(process.env)
  const expressStripe =
    stripeConfigured &&
    isStripeWalletsEnabled(process.env) &&
    Boolean((process.env.STRIPE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY || "").trim())
  const expressPayPal =
    paypalConfigured &&
    Boolean((process.env.PAYPAL_CLIENT_ID || "").trim())
  const payLaterEnabled =
    (stripeConfigured && process.env.STRIPE_PAY_LATER_ENABLED === "1") ||
    (paypalConfigured && process.env.PAYPAL_PAY_LATER_ENABLED === "1")

  let payLaterConfig: {
    installments: number
    min_amount: number
    max_amount: number
    currency: string
    provider: string
    placeholder: boolean
  } | null = null
  if (payLaterEnabled) {
    try {
      const siteJson = JSON.parse(
        readFileSync(join(resolveRepoDataDir(), "site.json"), "utf8")
      ) as {
        payLater?: {
          installments?: number
          minAmount?: number
          maxAmount?: number
          currency?: string
          placeholder?: boolean
        }
      }
      if (
        siteJson.payLater &&
        typeof siteJson.payLater.installments === "number" &&
        siteJson.payLater.installments >= 2 &&
        typeof siteJson.payLater.minAmount === "number" &&
        typeof siteJson.payLater.maxAmount === "number"
      ) {
        payLaterConfig = {
          installments: siteJson.payLater.installments,
          min_amount: siteJson.payLater.minAmount,
          max_amount: siteJson.payLater.maxAmount,
          currency: (siteJson.payLater.currency || "USD").toUpperCase(),
          provider:
            paypalConfigured && process.env.PAYPAL_PAY_LATER_ENABLED === "1"
              ? "PayPal Pay Later"
              : "Klarna / Afterpay via Stripe",
          placeholder: Boolean(siteJson.payLater.placeholder),
        }
      }
    } catch {
      payLaterConfig = null
    }
  }

  res.status(200).json({
    product: {
      id: product.id,
      handle: product.handle,
      title: product.title,
      pitch: design.pitch || product.description || "",
      thumbnail: product.thumbnail || null,
      images: (product.images || []).map((i) => i.url),
      categories: product.categories || [],
      options: (product.options || []).map((o) => ({
        id: o.id,
        title: o.title,
        values: (o.values || []).map((v) => v.value),
      })),
      variants,
      rating,
      review_count: reviewCount,
      real_rating: realRating,
      real_review_count: realReviewCount,
      badge,
    },
    counters,
    template: {
      id: template.id,
      handle: template.handle,
      version: template.version,
      name: template.name,
      product_type: template.product_type,
      category_path: template.category_path,
      print_area: template.print_area,
      option_axes: template.option_axes,
      size_chart: template.size_chart,
      gallery: galleryItems,
      personaliser_config: resolvedPersonaliserConfig,
      personaliser_fingerprint: personaliserFingerprint,
    },
    design: {
      id: design.id,
      uid: design.uid,
      title: design.title,
      pitch: design.pitch,
      tags: design.tags,
      sample_values: design.sample_values,
      demo: Boolean(design.demo),
    },
    quantity_breaks: quantityBreaks
      ? {
          tiers: quantityBreaks.tiers.map((t) => ({
            min_qty: t.minQty,
            percent_off: t.percentOff,
          })),
          placeholder: quantityBreaks.placeholder,
        }
      : null,
    payment_options: {
      express_stripe: expressStripe,
      express_paypal: expressPayPal,
      enabled_methods: enabledPaymentMethods.map((m) => ({
        id: m.id,
        code: m.code,
        label: m.label,
        description: m.description,
        test_mode: m.test_mode,
      })),
      pay_later: payLaterConfig,
    },
    shipping,
    delivery_estimate: firstAvailableDelivery,
    placeholder: anyPlaceholder,
    siblings,
  })
}
