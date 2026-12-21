import { productHref } from "./filters"
import type { ProductDetailPayload } from "./product"
import type { BreadcrumbItem } from "@/ui"

export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029")
}

function toAbsoluteUrl(pathOrUrl: string, origin: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl
  const cleanOrigin = origin.replace(/\/+$/, "")
  const cleanPath = pathOrUrl.startsWith("/") ? pathOrUrl : `/${pathOrUrl}`
  return `${cleanOrigin}${cleanPath}`
}

export function buildOrganizationJsonLd(input: {
  storeName: string
  origin: string
  realRating?: number | null
  realReviewCount?: number | null
}): Record<string, unknown> {
  const cleanOrigin = input.origin.replace(/\/+$/, "")
  const ld: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: input.storeName,
    url: cleanOrigin,
  }
  if (
    typeof input.realReviewCount === "number" &&
    Number.isFinite(input.realReviewCount) &&
    input.realReviewCount > 0 &&
    typeof input.realRating === "number" &&
    Number.isFinite(input.realRating) &&
    input.realRating > 0
  ) {
    ld.aggregateRating = {
      "@type": "AggregateRating",
      ratingValue: Number(input.realRating.toFixed(2)),
      reviewCount: Math.floor(input.realReviewCount),
      bestRating: 5,
      worstRating: 1,
    }
  }
  return ld
}

export function buildWebSiteJsonLd(input: {
  storeName: string
  origin: string
}): Record<string, unknown> {
  const cleanOrigin = input.origin.replace(/\/+$/, "")
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: input.storeName,
    url: cleanOrigin,
    potentialAction: {
      "@type": "SearchAction",
      target: {
        "@type": "EntryPoint",
        urlTemplate: `${cleanOrigin}/search?q={search_term_string}`,
      },
      "query-input": "required name=search_term_string",
    },
  }
}

export function buildBreadcrumbListJsonLd(
  items: BreadcrumbItem[],
  origin: string,
  currentPath?: string
): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, idx) => {
      const entry: Record<string, unknown> = {
        "@type": "ListItem",
        position: idx + 1,
        name: item.label,
      }
      if (item.href) {
        entry.item = toAbsoluteUrl(item.href, origin)
      } else if (currentPath) {
        entry.item = toAbsoluteUrl(currentPath, origin)
      }
      return entry
    }),
  }
}

export function buildProductJsonLd(input: {
  detail: ProductDetailPayload
  origin: string
  storeName: string
}): Record<string, unknown> {
  const { detail, origin, storeName } = input
  const productUrl = toAbsoluteUrl(
    productHref({ id: detail.product.id, handle: detail.product.handle }),
    origin
  )

  const rawImages = [
    ...(detail.product.thumbnail ? [detail.product.thumbnail] : []),
    ...(detail.product.images || []),
  ]
  const uniqueImages = [...new Set(rawImages.filter(Boolean))].map((img) =>
    toAbsoluteUrl(img, origin)
  )

  const availableVariants = detail.product.variants.filter(
    (v) => v.available && typeof v.price === "number" && v.price > 0
  )
  const pricedVariants = detail.product.variants.filter(
    (v) => typeof v.price === "number" && v.price > 0
  )
  const offerSource = availableVariants.length > 0 ? availableVariants : pricedVariants
  const prices = offerSource.map((v) => v.price as number)
  const minPrice = prices.length > 0 ? Math.min(...prices) : null
  const maxPrice = prices.length > 0 ? Math.max(...prices) : null
  const currency = offerSource[0]?.currency?.toUpperCase() || "USD"
  const availability =
    availableVariants.length > 0
      ? "https://schema.org/InStock"
      : "https://schema.org/OutOfStock"

  const offers =
    minPrice !== null && maxPrice !== null && minPrice !== maxPrice
      ? {
          "@type": "AggregateOffer",
          url: productUrl,
          priceCurrency: currency,
          lowPrice: minPrice.toFixed(2),
          highPrice: maxPrice.toFixed(2),
          offerCount: offerSource.length,
          availability,
        }
      : {
          "@type": "Offer",
          url: productUrl,
          priceCurrency: currency,
          ...(minPrice !== null ? { price: minPrice.toFixed(2) } : {}),
          availability,
        }

  const firstSku =
    detail.product.variants.find((v) => v.sku)?.sku || detail.product.handle

  const ld: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: detail.product.title,
    description: detail.product.pitch || `${detail.product.title} printed to order.`,
    sku: firstSku,
    url: productUrl,
    brand: {
      "@type": "Brand",
      name: storeName,
    },
    offers,
  }

  if (uniqueImages.length > 0) {
    ld.image = uniqueImages
  }

  // Only include AggregateRating when explicitly supplied verified non-demo fields are present.
  // Missing fields mean no rating markup (never fall back to display counts).
  const realCount = detail.product.real_review_count
  const realRating = detail.product.real_rating
  if (
    typeof realCount === "number" &&
    Number.isFinite(realCount) &&
    realCount > 0 &&
    typeof realRating === "number" &&
    Number.isFinite(realRating) &&
    realRating > 0
  ) {
    ld.aggregateRating = {
      "@type": "AggregateRating",
      ratingValue: Number(realRating.toFixed(2)),
      reviewCount: Math.floor(realCount),
      bestRating: 5,
      worstRating: 1,
    }
  }

  return ld
}

export function buildArticleJsonLd(input: {
  title: string
  description: string
  datePublished: string
  url: string
  image: string
  storeName: string
  origin: string
}): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: input.title,
    description: input.description,
    datePublished: input.datePublished,
    mainEntityOfPage: {
      "@type": "WebPage",
      "@id": toAbsoluteUrl(input.url, input.origin),
    },
    image: [toAbsoluteUrl(input.image, input.origin)],
    author: {
      "@type": "Organization",
      name: input.storeName,
      url: input.origin.replace(/\/+$/, ""),
    },
    publisher: {
      "@type": "Organization",
      name: input.storeName,
      url: input.origin.replace(/\/+$/, ""),
    },
  }
}
