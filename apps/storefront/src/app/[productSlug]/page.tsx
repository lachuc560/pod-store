import { Flag, HelpCircle, ShieldCheck } from "lucide-react"
import type { Metadata } from "next"
import { cookies } from "next/headers"
import { notFound, redirect } from "next/navigation"
import { Suspense } from "react"
import { preload } from "react-dom"
import { isConfigPersonalised, resolveStageBaseImage } from "@pod-store/personalizer"
import { JsonLd } from "@/components/JsonLd"
import { COUNTRY_COOKIE_NAME, REGION_COOKIE_NAME } from "@/lib/cookie-options"
import { DeliveryEstimateStatic } from "@/components/product/DeliveryEstimateStatic"
import { ExploreRelatedSearches } from "@/components/product/ExploreRelatedSearches"
import belowStyles from "@/components/product/ProductBelowFold.module.css"
import { ProductDetailsDisclosure } from "@/components/product/ProductDetailsDisclosure"
import { ProductFeaturesAndShare } from "@/components/product/ProductFeaturesAndShare"
import { ProductPageClient } from "@/components/product/ProductPageClient"
import clientStyles from "@/components/product/ProductPageServer.module.css"
import { ProductReviewsLoader } from "@/components/product/ProductReviewsLoader"
import { ProductReviewsStatic } from "@/components/product/ProductReviewsStatic"
import { RecentlyViewedSection } from "@/components/product/RecentlyViewedSection"
import { ShareMenu } from "@/components/product/ShareMenu"
import { filterOrderFaqs } from "@/components/product/order-faqs"
import { refineRelatedSearchTiles } from "@/components/product/related-search-tiles"
import { RELATED_CARDS_PER_ROW, RelatedCarousel } from "@/components/product/RelatedCarousel"
import { formatPriceUsd, productHref } from "@/lib/filters"
import { isApparelProductType } from "@/lib/format"
import { warmLocalImageAvif } from "@/lib/image-cache"
import { buildBreadcrumbListJsonLd, buildProductJsonLd } from "@/lib/jsonld"
import { fetchStoreRegions } from "@/lib/medusa"
import {
  fetchProductDetail,
  fetchProductReviews,
  getProductDetailsCopy,
  parseProductSlugParam,
  type ProductDetailPayload,
} from "@/lib/product"
import { buildRelatedSearchTiles, rankRelatedProducts } from "@/lib/related-products"
import {
  fetchRecentApprovedReviews,
  getStoreName,
  getStoreOrigin,
  searchCatalog,
} from "@/lib/search"
import {
  getCatalogSiteData,
  getFreeShippingThresholdUsd,
  resolveCategoryBySlug,
} from "@/lib/site-data"
import { Breadcrumbs, type BreadcrumbItem } from "@/ui/Breadcrumbs"
import { Rating } from "@/ui/Rating"
import { StoreImage } from "@/ui/StoreImage"

export const revalidate = 300
export const fetchCache = "default-cache"

interface ProductPageProps {
  params: Promise<{ productSlug: string }>
}

function toAbsoluteUrl(pathOrUrl: string, origin: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl
  const cleanOrigin = origin.replace(/\/+$/, "")
  const cleanPath = pathOrUrl.startsWith("/") ? pathOrUrl : `/${pathOrUrl}`
  return `${cleanOrigin}${cleanPath}`
}

function formatTagLabel(slug: string): string {
  return slug
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
}

export async function generateMetadata({ params }: ProductPageProps): Promise<Metadata> {
  const { productSlug } = await params
  const parsed = parseProductSlugParam(productSlug)
  if (!parsed) return { title: "Page not found" }

  const res = await fetchProductDetail(parsed.handle)
  if (!res.ok) return { title: "Product not found" }

  const { product } = res.data
  const origin = getStoreOrigin()
  const storeName = getStoreName()
  const canonicalPath = productHref({ id: product.id, handle: product.handle })
  const canonicalUrl = toAbsoluteUrl(canonicalPath, origin)
  const description = product.pitch || `Shop ${product.title}, printed to order.`
  const rawImg = product.thumbnail || product.images[0] || null
  const ogImage = rawImg ? toAbsoluteUrl(rawImg, origin) : null

  return {
    title: product.title,
    description,
    alternates: {
      canonical: canonicalPath,
    },
    openGraph: {
      title: product.title,
      description,
      type: "website",
      url: canonicalUrl,
      siteName: storeName,
      ...(ogImage ? { images: [{ url: ogImage, alt: product.title }] } : {}),
    },
    twitter: {
      card: ogImage ? "summary_large_image" : "summary",
      title: product.title,
      description,
      ...(ogImage ? { images: [ogImage] } : {}),
    },
  }
}

const EXPLORE_TILE_LIMIT = 8

async function BelowFoldReviewsAndRelated({
  detail,
  breadcrumbs,
  personalisedTypes,
}: {
  detail: ProductDetailPayload
  breadcrumbs: BreadcrumbItem[]
  personalisedTypes: Record<string, boolean>
}) {
  const { categories, site } = getCatalogSiteData()
  const productType = detail.template.product_type
  const detailsCopy = getProductDetailsCopy(productType)
  const orderFaqs = filterOrderFaqs(site.orderFaqs ?? [], {
    isApparel: isApparelProductType(productType),
    isPersonalised: isConfigPersonalised(detail.template.personaliser_config),
  })

  const [catalogRes, reviewsData, recentShopReviews] = await Promise.all([
    searchCatalog({ limit: 100 }),
    fetchProductReviews(detail.product.handle, { page: 1, limit: 3 }),
    fetchRecentApprovedReviews(1),
  ])

  const allHits = catalogRes.ok ? catalogRes.data.hits : []
  const relatedHits = rankRelatedProducts({
    currentId: detail.product.id,
    currentProductType: productType,
    currentTags: detail.design.tags,
    candidates: allHits,
    limit: RELATED_CARDS_PER_ROW * 2,
  }).map((h) => ({
    ...h,
    thumbnail:
      h.thumbnail && /^\/img\/.+\.(?:jpe?g|png|webp)$/i.test(h.thumbnail) && !h.thumbnail.includes("?")
        ? `${h.thumbnail}?w=320`
        : h.thumbnail,
    hover_image: null,
  }))

  // Build extra candidates so near-duplicate terms can be dropped and the list still fills up.
  const relatedSearchTiles = refineRelatedSearchTiles(
    buildRelatedSearchTiles({
      currentTags: detail.design.tags,
      currentProductType: productType,
      catalogHits: allHits,
      categories,
      siteTopics: site.topics,
      minProducts: 3,
      limit: EXPLORE_TILE_LIMIT * 2,
    }),
    allHits
  ).slice(0, EXPLORE_TILE_LIMIT)

  const freeShippingThreshold = getFreeShippingThresholdUsd()
  const categoryLinks = breadcrumbs
    .filter((b): b is { label: string; href: string } => Boolean(b.href && b.href !== "/"))
    .map((b) => ({ label: b.label, href: b.href }))

  const rawTagSlugs = [
    ...(detail.design.tags?.occasion || []),
    ...(detail.design.tags?.recipient || []),
    ...(detail.design.tags?.interest || []),
    ...(detail.design.tags?.style || []),
  ]
  const themes = [...new Set(rawTagSlugs.map((s) => s.trim().toLowerCase()).filter(Boolean))].map(
    (slug) => ({
      slug,
      label: formatTagLabel(slug),
    })
  )

  const defaultVariant =
    detail.product.variants.find((v) => v.available) || detail.product.variants[0] || null
  const shipFromCountries = detail.shipping?.ship_from ?? []
  const reportDesignHref = `/support?topic=report-design&product=${encodeURIComponent(detail.product.handle)}`

  return (
    <>
      <ProductReviewsLoader
        productHandle={detail.product.handle}
        productTitle={detail.product.title}
        shopReviewCount={recentShopReviews.total_approved}
        activeTopic={reviewsData.active_topic}
      >
        <ProductReviewsStatic
          initialData={reviewsData}
          shopReviewCount={recentShopReviews.total_approved}
        />
      </ProductReviewsLoader>

      <RelatedCarousel
        products={relatedHits}
        freeShippingThreshold={freeShippingThreshold}
        personalisedTypes={personalisedTypes}
      />

      <ExploreRelatedSearches tiles={relatedSearchTiles} />

      {/* SKU, taxonomy, feature table and specs: a full-width "Product details" disclosure,
          closed on phones and open by default from 990px. Order FAQs follow, filtered to
          this product's kind. Share controls live by the buy button. */}
      <div className={clientStyles.infoGrid}>
        <section className={clientStyles.accordionGroup} aria-label="Product details">
          <ProductDetailsDisclosure
            className={clientStyles.accordion}
            summaryClassName={clientStyles.accordionSummary}
            summary={<span>Product details</span>}
          >
            <div className={clientStyles.productDetailsBody}>
              <ProductFeaturesAndShare
                categoryLinks={categoryLinks}
                sku={defaultVariant?.sku ?? null}
                themes={themes}
                material={detailsCopy.materials}
                shipFromCountries={shipFromCountries}
              />
              <dl className={clientStyles.specList}>
                <div>
                  <dt>Materials</dt>
                  <dd>{detailsCopy.materials}</dd>
                </div>
                <div>
                  <dt>Care instructions</dt>
                  <dd>{detailsCopy.care}</dd>
                </div>
                <div>
                  <dt>Production</dt>
                  <dd>{detailsCopy.production}</dd>
                </div>
              </dl>
            </div>
          </ProductDetailsDisclosure>
        </section>

        {orderFaqs.length > 0 && (
          <section className={clientStyles.accordionGroup} aria-label="Order questions">
            <h2 className={clientStyles.sectionTitle}>Order FAQs</h2>
            <div className={clientStyles.faqList} data-testid="order-faqs">
              {orderFaqs.map((faq) => (
                <details key={faq.question} className={clientStyles.accordion}>
                  <summary className={clientStyles.accordionSummary}>
                    <span>{faq.question}</span>
                  </summary>
                  <p className={clientStyles.accordionBody}>{faq.answer}</p>
                </details>
              ))}
            </div>
          </section>
        )}
      </div>

      <div className={belowStyles.bottomBreadcrumbRow} data-testid="bottom-breadcrumb-row">
        <Breadcrumbs items={breadcrumbs} className={clientStyles.productBreadcrumbs} />
        <a
          href={reportDesignHref}
          className={belowStyles.bottomReportLink}
          data-testid="bottom-report-design-link"
        >
          <Flag size={13} aria-hidden="true" />
          <span>Report this design</span>
        </a>
      </div>

      <RecentlyViewedSection
        currentProductId={detail.product.id}
        freeShippingThreshold={freeShippingThreshold}
        personalisedTypes={personalisedTypes}
      />
    </>
  )
}

export default async function ProductPage({ params }: ProductPageProps) {
  const { productSlug } = await params
  const parsed = parseProductSlugParam(productSlug)
  if (!parsed) {
    notFound()
  }

  const cookieStore = await cookies()
  const preferredRegionId = cookieStore.get(REGION_COOKIE_NAME)?.value?.trim() || null
  const preferredCountry = cookieStore.get(COUNTRY_COOKIE_NAME)?.value?.trim().toUpperCase() || null

  const regionsRes = await fetchStoreRegions()
  const activeRegion =
    regionsRes.ok && regionsRes.regions.length > 0
      ? (preferredRegionId
          ? regionsRes.regions.find((r) => r.id === preferredRegionId)
          : undefined) ||
        (preferredCountry
          ? regionsRes.regions.find((r) =>
              (r.countries || []).some((c) => c.iso_2?.toUpperCase() === preferredCountry)
            )
          : undefined) ||
        regionsRes.regions.find((r) =>
          (r.countries || []).some((c) => c.iso_2?.toUpperCase() === "US")
        ) ||
        regionsRes.regions[0]
      : null

  const regionCountry =
    (preferredCountry &&
    activeRegion?.countries?.some((c) => c.iso_2?.toUpperCase() === preferredCountry)
      ? preferredCountry
      : null) ||
    activeRegion?.countries?.find((c) => c.iso_2?.toUpperCase() === "US")?.iso_2?.toUpperCase() ||
    activeRegion?.countries?.[0]?.iso_2?.toUpperCase() ||
    "US"

  const detailRes = await fetchProductDetail(parsed.handle, {
    regionId: activeRegion?.id,
    country: regionCountry,
  })

  if (!detailRes.ok) {
    notFound()
  }

  const detail = detailRes.data
  if (detail.product.id !== parsed.id) {
    redirect(productHref({ id: detail.product.id, handle: detail.product.handle }))
  }

  const pzConfig = detail.template.personaliser_config
  const isPersonalisedProduct = isConfigPersonalised(pzConfig)
  const firstAvailableOpts = detail.product.variants.find((v) => v.available)?.options ?? {}
  const lcpRaw =
    isPersonalisedProduct && pzConfig
      ? resolveStageBaseImage(pzConfig, {}, firstAvailableOpts, detail.product.thumbnail) ||
        detail.product.thumbnail
      : detail.product.thumbnail || detail.product.images[0] || null
  const lcpPreloadHref =
    lcpRaw && /^\/img\/.+\.(?:jpe?g|png|webp)$/i.test(lcpRaw) && !lcpRaw.includes("?")
      ? `${lcpRaw}?w=240`
      : null
  if (lcpRaw && lcpPreloadHref) {
    preload(lcpPreloadHref, { as: "image", fetchPriority: "high" })
    void warmLocalImageAvif(lcpRaw, 240)
  }

  const { site, personalisedTypes } = getCatalogSiteData()
  const freeShippingThreshold = getFreeShippingThresholdUsd()
  const resolvedCat = resolveCategoryBySlug(detail.template.product_type)
  const breadcrumbs: BreadcrumbItem[] = [{ label: "Home", href: "/" }]
  if (resolvedCat?.kind === "type") {
    breadcrumbs.push({
      label: resolvedCat.group.name,
      href: `/shop/${resolvedCat.group.slug}`,
    })
    breadcrumbs.push({
      label: resolvedCat.type.name,
      href: `/shop/${resolvedCat.type.type}`,
    })
  }
  breadcrumbs.push({ label: detail.product.title })

  const origin = getStoreOrigin()
  const storeName = getStoreName()
  const canonicalPath = productHref({ id: detail.product.id, handle: detail.product.handle })
  const canonicalUrl = toAbsoluteUrl(canonicalPath, origin)
  const rawImg = detail.product.thumbnail || detail.product.images[0] || null
  const absoluteImageUrl = rawImg ? toAbsoluteUrl(rawImg, origin) : null

  const stagePlaceholder =
    isPersonalisedProduct && lcpRaw ? (
      <div className={clientStyles.pzStageShell} aria-hidden="true">
        <div className={clientStyles.pzStageLabelRow}>
          <span className={clientStyles.pzStageLabel}>Live preview</span>
          <span className={clientStyles.pzStageModeTag}>Example</span>
        </div>
        <div className={clientStyles.pzStageBox}>
          <StoreImage
            src={
              /^\/img\/.+\.(?:jpe?g|png|webp)$/i.test(lcpRaw) && !lcpRaw.includes("?")
                ? `${lcpRaw}?w=240`
                : lcpRaw
            }
            alt={detail.product.title}
            width={240}
            height={240}
            priority
            className={clientStyles.pzStageImg}
          />
        </div>
        <p className={clientStyles.pzStageHint}>Live preview updates as you customize</p>
      </div>
    ) : null

  const defaultDeliveryKey = detail.delivery_estimate
    ? JSON.stringify(detail.delivery_estimate)
    : null
  const slimDetail: ProductDetailPayload = {
    ...detail,
    shipping: null,
    payment_options: detail.payment_options
      ? {
          ...detail.payment_options,
          enabled_methods: [],
        }
      : null,
    template: {
      ...detail.template,
      id: "",
      category_path: "",
      personaliser_fingerprint: null,
    },
    product: {
      ...detail.product,
      pitch: "",
      rating: null,
      review_count: 0,
      real_review_count: 0,
      real_rating: null,
      categories: [],
      options: detail.template.option_axes.length > 0 ? [] : detail.product.options,
      variants: detail.product.variants.map((v) => ({
        ...v,
        ship_from: null,
        production_days_min: null,
        production_days_max: null,
        delivery_estimate:
          v.delivery_estimate && JSON.stringify(v.delivery_estimate) === defaultDeliveryKey
            ? null
            : v.delivery_estimate,
      })),
    },
    design: {
      ...detail.design,
      id: "",
      uid: "",
      title: "",
      pitch: "",
      tags: { recipient: [], occasion: [], interest: [], style: [] },
    },
  }

  const supportTicketHref = `/support?product=${encodeURIComponent(detail.product.handle)}`
  const reportDesignHref = `/support?topic=report-design&product=${encodeURIComponent(detail.product.handle)}`

  const paymentOptionsSlot =
    detail.payment_options && detail.payment_options.enabled_methods.length > 0 ? (
      <div className={clientStyles.paymentDisclosure} data-testid="more-payment-options">
        <ul className={clientStyles.paymentList}>
          {detail.payment_options.enabled_methods.map((method) => (
            <li key={method.id} className={clientStyles.paymentItem}>
              <strong>{method.label}</strong>
              <span>{method.description}</span>
            </li>
          ))}
        </ul>
      </div>
    ) : null

  const guaranteeAndPoliciesSlot = (
    <div className={clientStyles.guaranteePoliciesGroup}>
      {site.guarantee && (
        <a
          href={site.guarantee.href}
          className={clientStyles.guaranteeCard}
          data-testid="guarantee-block"
        >
          <svg
            width={32}
            height={32}
            viewBox="0 0 32 32"
            fill="none"
            className={clientStyles.guaranteeSeal}
            aria-hidden="true"
          >
            <path
              d="M16 2.5L20 4.8L24.6 4.9L26.9 8.9L30 12.2L29.2 16.8L30 21.4L26.9 24.7L24.6 28.7L20 28.8L16 31.1L12 28.8L7.4 28.7L5.1 24.7L2 21.4L2.8 16.8L2 12.2L5.1 8.9L7.4 4.9L12 4.8L16 2.5Z"
              stroke="currentColor"
              strokeWidth={1.8}
              fill="none"
            />
            <path
              d="M11 16.5L14.5 20L21.5 13"
              stroke="currentColor"
              strokeWidth={2.2}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <div className={clientStyles.guaranteeCopy}>
            <strong className={clientStyles.guaranteeTitle}>{site.guarantee.title}</strong>
            <span className={clientStyles.guaranteeText}>{site.guarantee.text}</span>
          </div>
        </a>
      )}

      <div className={clientStyles.policySupportCard} data-testid="buy-trust-row">
        {(site.returnsPolicy || site.returnsStatement?.text) && (
          <div className={clientStyles.policyRow} data-testid="returns-statement">
            <ShieldCheck size={16} className={clientStyles.trustIcon} aria-hidden="true" />
            <div className={clientStyles.policyBody}>
              <span className={clientStyles.policyLabel}>Policies</span>
              <span className={clientStyles.policyValue}>
                {site.returnsPolicy?.eligibilityLine ?? site.returnsStatement?.text}{" "}
                <a
                  href={site.returnsPolicy?.href || "/returns"}
                  className={clientStyles.inlineLink}
                >
                  Returns policy
                </a>
              </span>
            </div>
          </div>
        )}
        <div className={clientStyles.policyRow}>
          <HelpCircle size={16} className={clientStyles.trustIcon} aria-hidden="true" />
          <div className={clientStyles.policyBody}>
            <span className={clientStyles.policyLabel}>Need support?</span>
            <div className={clientStyles.supportLinks}>
              <a
                href={supportTicketHref}
                className={clientStyles.helpLink}
                data-testid="need-help-link"
              >
                <span>Submit a ticket</span>
              </a>
              <a
                href={reportDesignHref}
                className={clientStyles.reportLink}
                data-testid="report-design-link"
              >
                <Flag size={13} aria-hidden="true" />
                <span>Report this design</span>
              </a>
            </div>
          </div>
        </div>
      </div>
    </div>
  )

  const siblingsSlot =
    detail.siblings.length > 0 ? (
      <section
        className={clientStyles.siblingsSection}
        aria-label="Same design on other products"
      >
        <h2 className={clientStyles.sectionTitle}>Same design on</h2>
        <div className={clientStyles.siblingsList} data-testid="same-design-siblings">
          {detail.siblings.map((sib) => (
            <a
              key={sib.id}
              href={productHref({ id: sib.id, handle: sib.handle })}
              className={clientStyles.siblingCard}
            >
              {sib.thumbnail && (
                <StoreImage
                  src={
                    /^\/img\/.+\.(?:jpe?g|png|webp)$/i.test(sib.thumbnail) &&
                    !sib.thumbnail.includes("?")
                      ? `${sib.thumbnail}?w=160`
                      : sib.thumbnail
                  }
                  alt={sib.template_name || sib.title}
                  width={64}
                  height={64}
                  className={clientStyles.siblingImg}
                />
              )}
              <div className={clientStyles.siblingMeta}>
                <span className={clientStyles.siblingName}>
                  {sib.template_name || sib.product_type || sib.title}
                </span>
                {sib.price_min !== null && (
                  <span className={clientStyles.siblingPrice}>
                    From {formatPriceUsd(sib.price_min)}
                  </span>
                )}
              </div>
            </a>
          ))}
        </div>
      </section>
    ) : null

  const detailsCopyForDesc = getProductDetailsCopy(detail.template.product_type)
  const descriptionText =
    (detail.product.pitch && detail.product.pitch.trim()) ||
    (detail.design.pitch && detail.design.pitch.trim()) ||
    `${detail.product.title}, printed to order. ${detailsCopyForDesc.materials}`

  const descriptionSlot = (
    <div className={clientStyles.descriptionCard}>
      <h2 className={clientStyles.descriptionHeading}>Description</h2>
      <p className={clientStyles.descriptionText}>{descriptionText}</p>
      <p className={clientStyles.descriptionMeta}>{detailsCopyForDesc.materials}</p>
    </div>
  )

  return (
    <div className={clientStyles.productPage}>
      <JsonLd data={buildProductJsonLd({ detail, origin, storeName })} />
      <JsonLd data={buildBreadcrumbListJsonLd(breadcrumbs, origin, canonicalPath)} />
      <Breadcrumbs items={breadcrumbs} className={clientStyles.productBreadcrumbs} />

      <ProductPageClient
        detail={{ ...slimDetail, siblings: [] }}
        returnsStatement={site.returnsStatement?.text ?? null}
        returnsPolicy={
          site.returnsPolicy
            ? {
                linkLabel: site.returnsPolicy.linkLabel,
                summary: site.returnsPolicy.summary,
                eligibilityLine: site.returnsPolicy.eligibilityLine,
                windowDays: site.returnsPolicy.windowDays,
                href: site.returnsPolicy.href,
              }
            : null
        }
        deliveryOnTimeShare={site.delivery?.onTimeShare ?? null}
        freeShippingThreshold={freeShippingThreshold}
        stagePlaceholder={stagePlaceholder}
        ratingSlot={
          <Rating
            rating={detail.product.rating}
            count={detail.product.review_count}
            showScore
          />
        }
        deliveryEstimateSlot={
          <DeliveryEstimateStatic
            estimate={
              (detail.product.variants.find((v) => v.available) ?? detail.product.variants[0])
                ?.delivery_estimate ?? detail.delivery_estimate
            }
            returnsEligibilityLine={
              site.returnsPolicy?.eligibilityLine ?? site.returnsStatement?.text ?? null
            }
            onTimeShare={site.delivery?.onTimeShare ?? null}
          />
        }
        guaranteeAndPoliciesSlot={guaranteeAndPoliciesSlot}
        descriptionSlot={descriptionSlot}
        paymentOptionsSlot={paymentOptionsSlot}
        siblingsSlot={siblingsSlot}
        shareSlot={
          <ShareMenu
            title={detail.product.title}
            canonicalUrl={canonicalUrl}
            imageUrl={absoluteImageUrl}
          />
        }
      />

      <Suspense fallback={null}>
        <BelowFoldReviewsAndRelated
          detail={detail}
          breadcrumbs={breadcrumbs}
          personalisedTypes={personalisedTypes}
        />
      </Suspense>
    </div>
  )
}
