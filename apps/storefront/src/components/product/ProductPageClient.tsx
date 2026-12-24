"use client"

import type {
  PersonaliserChangeDetail,
  PersonaliserConfig,
  PersonaliserData,
} from "@pod-store/personalizer"
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react"
import { useCart } from "@/components/CartContext"
import type { PersonalizerElementProps, PersonalizerHandle } from "@/components/PersonalizerElement"
import { emitAnalyticsEvent } from "@/lib/analytics-client"
import {
  formatDateRange,
  formatPriceUsd,
  isApparelProductType,
} from "@/lib/format"
import type {
  ProductDetailPayload,
  ProductDetailVariant,
  ProductPaymentOptions,
} from "@/lib/product"
import { computeConfiguredTotal, computeTierUnitPrice } from "@/lib/product-pricing"
import { Button } from "@/ui/Button"
import { Price } from "@/ui/Price"
import { StoreImage } from "@/ui/StoreImage"
import { WishlistButton } from "@/ui/WishlistButton"
import {
  imageColourFromStageVariants,
  isColourAxisName,
  previewColourCaption,
  swatchFillsFor,
} from "./colour-options"
import { ColourSwatchGroup } from "./ColourSwatchGroup"
import type { DeliveryEstimateCardProps } from "./DeliveryEstimateCard"
import type { GroupOrderRow, GroupOrderSectionProps } from "./GroupOrderSection"
import type { PersonalisedGalleryZoomProps } from "./PersonalisedGalleryZoom"
import type { PhotoGuidelinesDialogProps } from "./PhotoGuidelinesDialog"
import type { ProductGalleryProps, ProductGallerySlide } from "./ProductGallery"
import styles from "./ProductPageClient.module.css"
import type { SizeChartDialogProps } from "./SizeChartDialog"
import type { StickyBuyBarProps } from "./StickyBuyBar"

const MAX_LINE_QUANTITY = 50
const SHIPPING_PREF_KEY = "pod_store_preferred_shipping"

function isConfigPersonalised(config: PersonaliserConfig | null | undefined): boolean {
  return Boolean(config && Array.isArray(config.fields) && config.fields.length > 0)
}

function hasPhotoUploadField(config: PersonaliserConfig | null | undefined): boolean {
  return Boolean(
    config &&
      Array.isArray(config.fields) &&
      config.fields.some((f) => f.type === "photo")
  )
}

export function shouldShowExpressStripe(
  paymentOptions: ProductPaymentOptions | null | undefined,
  supportsWalletRequest: boolean
): boolean {
  return paymentOptions?.express_stripe === true && supportsWalletRequest
}

export function ExpressCheckoutButtons({
  showExpressStripe,
  showExpressPayPal,
}: {
  showExpressStripe: boolean
  showExpressPayPal: boolean
}) {
  if (!showExpressStripe && !showExpressPayPal) return null
  return (
    <div className={styles.expressPayRow} data-testid="express-payment-area">
      {showExpressStripe && (
        <a href="/checkout?express=stripe" className={styles.expressBtn}>
          Express checkout with Apple Pay / Google Pay
        </a>
      )}
      {showExpressPayPal && (
        <a href="/checkout?express=paypal" className={styles.expressBtn}>
          Express checkout with PayPal
        </a>
      )}
    </div>
  )
}

export interface SiteReturnsPolicyProp {
  linkLabel: string
  summary: string
  eligibilityLine: string
  windowDays: number
  href: string
}

export interface ProductPageClientProps {
  detail: ProductDetailPayload
  returnsStatement?: string | null
  returnsPolicy?: SiteReturnsPolicyProp | null
  deliveryOnTimeShare?: number | null
  freeShippingThreshold?: number | null
  stagePlaceholder?: ReactNode
  ratingSlot?: ReactNode
  deliveryEstimateSlot?: ReactNode
  guaranteeAndPoliciesSlot?: ReactNode
  descriptionSlot?: ReactNode
  paymentOptionsSlot?: ReactNode
  siblingsSlot?: ReactNode
  /** Share control rendered beside the wishlist heart next to the buy button. */
  shareSlot?: ReactNode
  /** Heading level of the product title. A page with its own `h1` passes 3. */
  titleLevel?: 1 | 3
}

function ProductAccordionSection({
  idKey,
  title,
  summary,
  open,
  onToggle,
  children,
}: {
  idKey: string
  title: string
  summary?: string | null
  open: boolean
  onToggle: () => void
  children: ReactNode
}) {
  const panelId = `product-acc-panel-${idKey}`
  return (
    <div className={styles.accordionItem} data-testid={`product-accordion-${idKey}`}>
      <button
        type="button"
        className={styles.accordionTrigger}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={onToggle}
        data-testid={`accordion-trigger-${idKey}`}
      >
        <span className={styles.accordionHeadingGroup}>
          <span className={styles.accordionTitle}>{title}</span>
          {summary ? <span className={styles.accordionSummary}>{summary}</span> : null}
        </span>
        <svg
          width={16}
          height={16}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className={[styles.accordionChevron, open ? styles.accordionChevronOpen : ""]
            .filter(Boolean)
            .join(" ")}
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      <div
        id={panelId}
        className={[styles.accordionPanel, open ? styles.accordionPanelOpen : ""]
          .filter(Boolean)
          .join(" ")}
      >
        {children}
      </div>
    </div>
  )
}

function makeInitialOptions(detail: ProductDetailPayload): Record<string, string> {
  const firstAvailable = detail.product.variants.find((v) => v.available)
  if (firstAvailable && Object.keys(firstAvailable.options).length > 0) {
    return { ...firstAvailable.options }
  }
  const fallback: Record<string, string> = {}
  for (const axis of detail.template.option_axes) {
    if (axis.values[0]) fallback[axis.name] = axis.values[0]
  }
  return fallback
}

function isEditableTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false
  const tag = el.tagName.toLowerCase()
  if (tag === "input" || tag === "textarea" || tag === "select") {
    const type = (el.getAttribute("type") || "text").toLowerCase()
    return type !== "button" && type !== "submit" && type !== "checkbox" && type !== "radio"
  }
  return el.isContentEditable
}

export function ProductPageClient({
  detail,
  returnsStatement = null,
  returnsPolicy = null,
  deliveryOnTimeShare = null,
  freeShippingThreshold = null,
  stagePlaceholder = null,
  ratingSlot = null,
  deliveryEstimateSlot = null,
  guaranteeAndPoliciesSlot = null,
  descriptionSlot = null,
  paymentOptionsSlot = null,
  siblingsSlot = null,
  shareSlot = null,
  titleLevel = 1,
}: ProductPageClientProps) {
  const TitleTag = titleLevel === 3 ? "h3" : "h1"
  const { addItems } = useCart()
  const [selectedOptions, setSelectedOptions] = useState<Record<string, string>>(() =>
    makeInitialOptions(detail)
  )
  const [quantity, setQuantity] = useState(1)
  const [selectedShippingCode, setSelectedShippingCode] = useState<"standard" | "premium">(
    "standard"
  )
  const [returnsPopoverOpen, setReturnsPopoverOpen] = useState(false)
  const [sizeChartOpen, setSizeChartOpen] = useState(false)
  const [photoGuideOpen, setPhotoGuideOpen] = useState(false)
  const [SizeChartComp, setSizeChartComp] = useState<ComponentType<SizeChartDialogProps> | null>(
    null
  )
  const [PhotoGuideComp, setPhotoGuideComp] =
    useState<ComponentType<PhotoGuidelinesDialogProps> | null>(null)
  const [PersonalizerComp, setPersonalizerComp] =
    useState<ComponentType<PersonalizerElementProps> | null>(null)
  const [GroupOrderComp, setGroupOrderComp] =
    useState<ComponentType<GroupOrderSectionProps> | null>(null)
  const [GalleryComp, setGalleryComp] = useState<ComponentType<ProductGalleryProps> | null>(null)
  const [PzZoomComp, setPzZoomComp] =
    useState<ComponentType<PersonalisedGalleryZoomProps> | null>(null)
  const [StickyComp, setStickyComp] = useState<ComponentType<StickyBuyBarProps> | null>(null)
  const [DeliveryComp, setDeliveryComp] =
    useState<ComponentType<DeliveryEstimateCardProps> | null>(null)
  const [deliveryInteractive, setDeliveryInteractive] = useState(false)
  const [groupRows, setGroupRows] = useState<GroupOrderRow[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [ctaScrolledAbove, setCtaScrolledAbove] = useState(false)
  const [fieldFocused, setFieldFocused] = useState(false)
  const [pzComplete, setPzComplete] = useState(false)
  const [pzMounted, setPzMounted] = useState(false)
  const [pzReady, setPzReady] = useState(false)
  const [pzVersion, setPzVersion] = useState(0)
  const [reorderInitialData, setReorderInitialData] = useState<PersonaliserData | null>(null)
  const [reorderBanner, setReorderBanner] = useState(false)
  const [openAccordions, setOpenAccordions] = useState<Record<string, boolean>>({})
  const [pzSlideIndex, setPzSlideIndex] = useState(0)
  const [pzZoomOpen, setPzZoomOpen] = useState(false)
  const [supportsWalletRequest, setSupportsWalletRequest] = useState(false)

  const toggleAccordion = useCallback((key: string) => {
    setOpenAccordions((prev) => ({ ...prev, [key]: !prev[key] }))
  }, [])

  const pzRef = useRef<PersonalizerHandle>(null)
  const pzStateRef = useRef<PersonaliserChangeDetail | null>(null)
  const personaliserSectionRef = useRef<HTMLElement>(null)
  const mainCtaRef = useRef<HTMLDivElement>(null)
  const returnsPopoverRef = useRef<HTMLDivElement>(null)
  const pendingFocusPersonaliserRef = useRef(false)
  const returnsPopoverId = useId()

  useEffect(() => {
    if (typeof window === "undefined") return
    const hash = window.location.hash.toLowerCase()
    const params = new URLSearchParams(window.location.search)
    if (hash === "#personalise" || params.get("focus") === "personalise") {
      pendingFocusPersonaliserRef.current = true
    }
    const reorderKey = params.get("reorder")
    if (reorderKey) {
      void import("./reorder-storage").then(({ readStoredReorderPayload }) => {
        const parsed = readStoredReorderPayload(reorderKey)
        if (!parsed) return
        if (parsed.data && typeof parsed.data === "object") {
          setReorderInitialData(parsed.data)
          setReorderBanner(true)
          setPzMounted(true)
        }
        if (parsed.options && typeof parsed.options === "object") {
          setSelectedOptions((prev) => ({ ...prev, ...parsed.options }))
        }
      })
    }
    try {
      const savedPref = window.localStorage.getItem(SHIPPING_PREF_KEY)
      if (savedPref === "premium") {
        setSelectedShippingCode("premium")
        setDeliveryInteractive(true)
      }
    } catch {
      // Ignore storage failures
    }
    setSupportsWalletRequest(
      Boolean(
        detail.payment_options?.express_stripe === true &&
          typeof window.PaymentRequest === "function"
      )
    )
  }, [detail.payment_options?.express_stripe])

  useEffect(() => {
    if (!returnsPopoverOpen) return
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setReturnsPopoverOpen(false)
    }
    function onPointerDown(e: MouseEvent) {
      if (
        returnsPopoverRef.current &&
        e.target instanceof Node &&
        !returnsPopoverRef.current.contains(e.target)
      ) {
        setReturnsPopoverOpen(false)
      }
    }
    document.addEventListener("keydown", onKeyDown)
    document.addEventListener("mousedown", onPointerDown)
    return () => {
      document.removeEventListener("keydown", onKeyDown)
      document.removeEventListener("mousedown", onPointerDown)
    }
  }, [returnsPopoverOpen])

  const personaliserConfig = detail.template.personaliser_config
  const isPersonalised = isConfigPersonalised(personaliserConfig)
  const hasPhotoField = hasPhotoUploadField(personaliserConfig)
  const isApparel = isApparelProductType(detail.template.product_type)

  useEffect(() => {
    if (!isPersonalised || typeof window === "undefined") return
    const section = personaliserSectionRef.current
    if (!section) return

    const mql = window.matchMedia("(min-width: 990px)")
    const syncDesktopStickyOffsets = () => {
      if (!mql.matches) {
        section.style.removeProperty("--pod-pz-stage-height")
        section.style.removeProperty("--pod-pz-desktop-bar-reserve")
        return
      }
      const stageEl =
        section.querySelector<HTMLElement>(".pod-pz__stage-col") ||
        section.querySelector<HTMLElement>("[data-pz-stage-shell]")
      const barEl = section.querySelector<HTMLElement>('[data-testid="personalised-gallery-controls"]')
      if (stageEl) {
        const stageH = Math.round(stageEl.getBoundingClientRect().height)
        if (stageH > 0) {
          section.style.setProperty("--pod-pz-stage-height", `${stageH}px`)
        }
      }
      if (barEl && pzSlideIndex === 0) {
        const barH = Math.round(barEl.getBoundingClientRect().height)
        section.style.setProperty("--pod-pz-desktop-bar-reserve", `${barH + 12}px`)
      } else {
        section.style.setProperty("--pod-pz-desktop-bar-reserve", "0px")
      }
    }

    syncDesktopStickyOffsets()
    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver === "function") {
      ro = new ResizeObserver(syncDesktopStickyOffsets)
      const stageEl = section.querySelector<HTMLElement>(".pod-pz__stage-col")
      const barEl = section.querySelector<HTMLElement>('[data-testid="personalised-gallery-controls"]')
      if (stageEl) ro.observe(stageEl)
      if (barEl) ro.observe(barEl)
    }
    mql.addEventListener("change", syncDesktopStickyOffsets)
    window.addEventListener("resize", syncDesktopStickyOffsets)
    return () => {
      ro?.disconnect()
      mql.removeEventListener("change", syncDesktopStickyOffsets)
      window.removeEventListener("resize", syncDesktopStickyOffsets)
    }
  }, [isPersonalised, pzReady, pzSlideIndex])

  useEffect(() => {
    if (!isPersonalised) return
    let active = true
    let id2 = 0
    let timer = 0
    const id1 = window.requestAnimationFrame(() => {
      id2 = window.requestAnimationFrame(() => {
        timer = window.setTimeout(() => {
          if (!active) return
          setPzMounted(true)
          void import("@/components/PersonalizerElement").then((m) => {
            if (active) setPersonalizerComp(() => m.PersonalizerElement)
          })
        }, 150)
      })
    })
    return () => {
      active = false
      window.cancelAnimationFrame(id1)
      if (id2) window.cancelAnimationFrame(id2)
      if (timer) window.clearTimeout(timer)
    }
  }, [isPersonalised])

  useEffect(() => {
    if (isPersonalised || GalleryComp) return
    let active = true
    void import("./ProductGallery").then((m) => {
      if (active) setGalleryComp(() => m.ProductGallery)
    })
    return () => {
      active = false
    }
  }, [isPersonalised, GalleryComp])

  useEffect(() => {
    if (!isApparel || GroupOrderComp) return
    let active = true
    void import("./GroupOrderSection").then((m) => {
      if (active) setGroupOrderComp(() => m.GroupOrderSection)
    })
    return () => {
      active = false
    }
  }, [isApparel, GroupOrderComp])

  useEffect(() => {
    if (!sizeChartOpen || SizeChartComp) return
    let active = true
    void import("./SizeChartDialog").then((m) => {
      if (active) setSizeChartComp(() => m.SizeChartDialog)
    })
    return () => {
      active = false
    }
  }, [sizeChartOpen, SizeChartComp])

  useEffect(() => {
    if (!photoGuideOpen || PhotoGuideComp) return
    let active = true
    void import("./PhotoGuidelinesDialog").then((m) => {
      if (active) setPhotoGuideComp(() => m.PhotoGuidelinesDialog)
    })
    return () => {
      active = false
    }
  }, [photoGuideOpen, PhotoGuideComp])

  const optionAxes =
    detail.template.option_axes.length > 0
      ? detail.template.option_axes
      : detail.product.options.map((o) => ({ name: o.title, values: o.values }))

  const findVariant = useCallback(
    (opts: Record<string, string>): ProductDetailVariant | null => {
      return (
        detail.product.variants.find((v) =>
          optionAxes.every((axis) => v.options[axis.name] === opts[axis.name])
        ) ?? null
      )
    },
    [detail.product.variants, optionAxes]
  )

  const selectedVariant = useMemo(
    () => findVariant(selectedOptions),
    [findVariant, selectedOptions]
  )

  // Keep server-rendered Features Table SKU cell synced with the selected variant
  useEffect(() => {
    if (!selectedVariant?.sku || typeof document === "undefined") return
    const skuEl = document.querySelector<HTMLElement>('[data-testid="feature-sku"]')
    if (skuEl && skuEl.textContent !== selectedVariant.sku) {
      skuEl.textContent = selectedVariant.sku
    }
  }, [selectedVariant?.sku])

  const isOptionValueAvailable = useCallback(
    (axisName: string, candidateValue: string): boolean => {
      const probe = { ...selectedOptions, [axisName]: candidateValue }
      const exact = findVariant(probe)
      if (exact) return exact.available
      return detail.product.variants.some(
        (v) => v.available && v.options[axisName] === candidateValue
      )
    },
    [selectedOptions, findVariant, detail.product.variants]
  )

  const axisPriceDisplay = useMemo(() => {
    const result = new Map<string, { differs: boolean; priceByValue: Map<string, number> }>()
    for (const axis of optionAxes) {
      const priceByValue = new Map<string, number>()
      const uniquePrices = new Set<number>()
      for (const val of axis.values) {
        const probe = { ...selectedOptions, [axis.name]: val }
        const matched =
          findVariant(probe) ||
          detail.product.variants.find(
            (v) => v.options[axis.name] === val && v.price !== null
          )
        if (matched && typeof matched.price === "number") {
          priceByValue.set(val, matched.price)
          uniquePrices.add(matched.price)
        }
      }
      result.set(axis.name, {
        differs: uniquePrices.size > 1,
        priceByValue,
      })
    }
    return result
  }, [optionAxes, selectedOptions, findVariant, detail.product.variants])

  useEffect(() => {
    const target = mainCtaRef.current
    if (!target || typeof IntersectionObserver === "undefined") return
    const updateFromRect = () => {
      const rect = target.getBoundingClientRect()
      setCtaScrolledAbove(rect.bottom < 0)
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0]
        if (!entry) return
        setCtaScrolledAbove(!entry.isIntersecting && entry.boundingClientRect.bottom < 0)
      },
      { threshold: 0 }
    )
    observer.observe(target)
    window.addEventListener("scroll", updateFromRect, { passive: true })
    return () => {
      observer.disconnect()
      window.removeEventListener("scroll", updateFromRect)
    }
  }, [])

  useEffect(() => {
    emitAnalyticsEvent({
      event_name: "view_item",
      product_id: detail.product.id,
      product_handle: detail.product.handle,
      metadata: { product_type: detail.template.product_type },
    })
  }, [detail.product.id, detail.product.handle, detail.template.product_type])

  useEffect(() => {
    function onFocusIn(e: FocusEvent) {
      if (isEditableTarget(e.target)) {
        setFieldFocused(true)
      }
    }
    function onFocusOut() {
      window.setTimeout(() => {
        setFieldFocused(isEditableTarget(document.activeElement))
      }, 0)
    }
    document.addEventListener("focusin", onFocusIn)
    document.addEventListener("focusout", onFocusOut)
    return () => {
      document.removeEventListener("focusin", onFocusIn)
      document.removeEventListener("focusout", onFocusOut)
    }
  }, [])

  const gallerySlides = useMemo<ProductGallerySlide[]>(() => {
    const out: ProductGallerySlide[] = []
    const seen = new Set<string>()
    const addSlide = (url: string | null | undefined, alt: string, kind: string) => {
      if (!url || seen.has(url)) return
      seen.add(url)
      out.push({ id: `${kind}-${out.length}`, url, alt, kind })
    }
    if (detail.product.thumbnail) {
      addSlide(detail.product.thumbnail, `${detail.product.title}, main view`, "mockup")
    }
    for (const img of detail.product.images) {
      addSlide(img, `${detail.product.title}, gallery photo`, "mockup")
    }
    for (const g of detail.template.gallery || []) {
      addSlide(g.url, g.alt || `${detail.product.title}, detail photo`, g.kind || "detail")
    }
    return out
  }, [detail.product.thumbnail, detail.product.images, detail.product.title, detail.template.gallery])

  // Personalised gallery slides: index 0 is Live Preview; indices 1..N are product/template photos
  const pzExtraSlides = useMemo(() => gallerySlides, [gallerySlides])
  const pzTotalSlides = isPersonalised ? 1 + pzExtraSlides.length : gallerySlides.length
  const activePzPhoto = pzSlideIndex > 0 ? pzExtraSlides[pzSlideIndex - 1] ?? null : null

  // "Shown in <colour>" under the picture when it may not match the selected colour.
  const colourAxis = optionAxes.find((a) => isColourAxisName(a.name)) ?? null
  const selectedColour = colourAxis ? (selectedOptions[colourAxis.name] ?? null) : null
  const displayedImage = isPersonalised
    ? activePzPhoto?.url ?? (personaliserConfig?.stage?.image || detail.product.thumbnail)
    : gallerySlides[0]?.url ?? null
  const previewCaption =
    colourAxis && selectedColour
      ? previewColourCaption({
          colourValues: colourAxis.values,
          selectedColour,
          imageColour: imageColourFromStageVariants({
            colourAxisName: colourAxis.name,
            colourValues: colourAxis.values,
            selectedColour,
            displayedImage,
            stageVariants:
              isPersonalised && !activePzPhoto ? personaliserConfig?.stage?.variants : null,
          }),
        })
      : null
  const previewCaptionNode = previewCaption ? (
    <p className={styles.previewCaption} data-testid="preview-colour-caption" aria-live="polite">
      {previewCaption}
    </p>
  ) : null

  useEffect(() => {
    if (!pzZoomOpen || PzZoomComp) return
    let active = true
    void import("./PersonalisedGalleryZoom").then((m) => {
      if (active) setPzZoomComp(() => m.PersonalisedGalleryZoom)
    })
    return () => {
      active = false
    }
  }, [pzZoomOpen, PzZoomComp])

  function handleSelectShippingMethod(code: "standard" | "premium") {
    setSelectedShippingCode(code)
    setDeliveryInteractive(true)
    try {
      window.localStorage.setItem(SHIPPING_PREF_KEY, code)
    } catch {
      // Ignore storage errors
    }
  }

  async function handleAddToCart() {
    setActionError(null)
    setSubmitting(true)
    try {
      const { runAddToCartAction } = await import("./add-to-cart-action")
      const res = await runAddToCartAction({
        selectedVariant,
        quantity,
        isPersonalised,
        personaliserConfig,
        pzHandle: pzRef.current,
        detail,
        groupRows,
        findVariant,
        totalItemsCount,
        selectedShippingCode,
        addItems,
      })
      if (!res.ok) {
        setActionError(res.error)
      } else if (res.clearedGroupRows) {
        setGroupRows([])
      }
    } finally {
      setSubmitting(false)
    }
  }

  const activeDelivery = selectedVariant
    ? (selectedVariant.delivery_estimate ?? detail.delivery_estimate)
    : null
  const needsInteractiveDelivery =
    deliveryInteractive ||
    !deliveryEstimateSlot ||
    Boolean(selectedVariant?.delivery_estimate)

  useEffect(() => {
    if (!needsInteractiveDelivery || DeliveryComp) return
    let active = true
    void import("./DeliveryEstimateCard").then((m) => {
      if (active) setDeliveryComp(() => m.DeliveryEstimateCard)
    })
    return () => {
      active = false
    }
  }, [needsInteractiveDelivery, DeliveryComp])
  const displayPrice = selectedVariant?.price ?? null
  const qtyBreakTiers = detail.quantity_breaks?.tiers ?? []

  const groupPriceInputs = useMemo(
    () =>
      groupRows.map((row) => ({
        unitPrice: findVariant(row.options)?.price ?? displayPrice,
        quantity: row.quantity,
      })),
    [groupRows, findVariant, displayPrice]
  )

  const pricingSummary = useMemo(
    () =>
      computeConfiguredTotal({
        unitPrice: displayPrice,
        quantity,
        groupItems: groupPriceInputs,
        quantityBreakTiers: qtyBreakTiers,
      }),
    [displayPrice, quantity, groupPriceInputs, qtyBreakTiers]
  )

  const totalItemsCount = pricingSummary.totalQuantity
  const activeBreakTier = pricingSummary.activeTier
  const effectiveUnitPrice = pricingSummary.effectiveUnitPrice
  const configuredTotal = pricingSummary.configuredTotal

  const addButtonLabel =
    groupRows.length > 0 ? `Add ${totalItemsCount} items to cart` : "Add to cart"

  const activeDeliveryOption = useMemo(() => {
    if (!activeDelivery) return null
    const opts = activeDelivery.options ?? []
    const matched = opts.find((o) => o.code === selectedShippingCode) || opts[0]
    if (matched) return matched
    return {
      code: "standard" as const,
      name: "Standard Shipping",
      description: "",
      price: activeDelivery.shipping_rate?.standard ?? 0,
      currency: activeDelivery.shipping_rate?.currency ?? "USD",
      transit_days: activeDelivery.transit_days,
      production_dates: activeDelivery.production_dates,
      shipped_dates: activeDelivery.shipped_dates,
      arrival_dates: activeDelivery.arrival_dates,
      placeholder: activeDelivery.placeholder,
    }
  }, [activeDelivery, selectedShippingCode])

  const oneLineDeliveryText = activeDeliveryOption
    ? `Arrives ${formatDateRange(
        activeDeliveryOption.arrival_dates.start,
        activeDeliveryOption.arrival_dates.end
      )}`
    : "Delivery time is confirmed at checkout."

  const getPreviewSvg = useCallback(() => {
    return pzRef.current?.clonePreviewSvg() ?? null
  }, [])

  const paymentOptions = detail.payment_options ?? null
  const showExpressStripe = shouldShowExpressStripe(paymentOptions, supportsWalletRequest)
  const showExpressPayPal = paymentOptions?.express_paypal === true
  const showExpressArea = showExpressStripe || showExpressPayPal

  const payLaterCfg = paymentOptions?.pay_later ?? null
  const payLaterAmount =
    payLaterCfg &&
    effectiveUnitPrice !== null &&
    effectiveUnitPrice >= payLaterCfg.min_amount &&
    effectiveUnitPrice <= payLaterCfg.max_amount
      ? Number((effectiveUnitPrice / payLaterCfg.installments).toFixed(2))
      : null

  const showStickyBar = ctaScrolledAbove && !fieldFocused
  const stickyNeedsPersonalise = isPersonalised && !pzComplete

  useEffect(() => {
    if (!showStickyBar || StickyComp) return
    let active = true
    void import("./StickyBuyBar").then((m) => {
      if (active) setStickyComp(() => m.StickyBuyBar)
    })
    return () => {
      active = false
    }
  }, [showStickyBar, StickyComp])

  const pageBadge =
    detail.product.badge && detail.product.badge.label
      ? detail.product.badge
      : detail.design.demo
        ? { kind: "sample" as const, label: "Sample design" }
        : null

  const badgeClass =
    pageBadge?.kind === "bestseller" || pageBadge?.kind === "seasonal"
      ? styles.badgeAccent
      : pageBadge?.kind === "popular" || pageBadge?.kind === "new"
        ? styles.badgeDark
        : styles.sampleBadge

  const minPhotoWidthPx = Math.max(
    1000,
    Math.round((detail.template.print_area?.width_in || 4) * (detail.template.print_area?.dpi || 300))
  )
  const minPhotoHeightPx = Math.max(
    1000,
    Math.round((detail.template.print_area?.height_in || 4) * (detail.template.print_area?.dpi || 300))
  )

  const topBuyBlock = (
    <div className={styles.buyTop}>
      {pageBadge && (
        <span
          className={badgeClass}
          data-testid={
            pageBadge.kind === "sample" ? "sample-design-badge" : "product-page-badge"
          }
          data-badge-kind={pageBadge.kind}
        >
          {pageBadge.label}
        </span>
      )}

      <TitleTag className={styles.title}>{detail.product.title}</TitleTag>

      {ratingSlot}

      {detail.counters?.visible &&
        detail.counters.in_carts_24h >= detail.counters.threshold && (
          <p className={styles.cartCounter} data-testid="in-carts-counter">
            <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z" /><path d="M3 6h18" /><path d="M16 10a4 4 0 0 1-8 0" /></svg>
            <span>In {detail.counters.in_carts_24h} carts in the last 24 hours</span>
          </p>
        )}

      <div className={styles.priceBlock}>
        <div className={styles.priceRow}>
          {displayPrice !== null ? (
            <Price
              price={effectiveUnitPrice ?? displayPrice}
              compareAt={
                activeBreakTier
                  ? displayPrice
                  : (selectedVariant?.compare_at_price ?? null)
              }
              freeShippingThreshold={freeShippingThreshold}
              size="lg"
              hidePercent
            />
          ) : (
            <span className={styles.stockBadge} data-testid="variant-unavailable">
              Unavailable
            </span>
          )}
          {selectedVariant && !selectedVariant.available && (
            <span className={styles.stockBadge}>Sold out</span>
          )}
        </div>

        {(isPersonalised || returnsPolicy) && (
          <div className={styles.priceSubRow}>
            {isPersonalised && (
              <p className={styles.priceIncluded} data-testid="personalisation-included">
                Personalization included
              </p>
            )}
            {returnsPolicy && (
              <div
                className={`${styles.returnsPopoverWrap} ${styles.desktopOnlyInline}`}
                ref={returnsPopoverRef}
              >
                <button
                  type="button"
                  className={styles.returnsLinkBtn}
                  aria-expanded={returnsPopoverOpen}
                  aria-controls={returnsPopoverId}
                  onClick={() => setReturnsPopoverOpen((open) => !open)}
                  data-testid="returns-popover-trigger"
                >
                  <span>{returnsPolicy.linkLabel}</span>
                </button>
                {returnsPopoverOpen && (
                  <div
                    id={returnsPopoverId}
                    role="dialog"
                    aria-label="Returns and reprint policy"
                    className={styles.returnsPopover}
                    data-testid="returns-popover"
                  >
                    <p className={styles.returnsPopoverText}>{returnsPolicy.summary}</p>
                    <a href={returnsPolicy.href} className={styles.returnsPopoverLink}>
                      Read full returns policy
                    </a>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {reorderBanner && (
        <p className={styles.reorderNotice} role="status" data-testid="reorder-confirmation-banner">
          Previous personalization loaded. Check your live preview before adding to cart.
        </p>
      )}

      {detail.product.pitch && <p className={styles.pitch}>{detail.product.pitch}</p>}

      {optionAxes.length > 0 && (
        <div className={styles.optionsStack}>
          {optionAxes.map((axis) => {
            const isSizeAxis = axis.name.toLowerCase() === "size"
            const currentVal = selectedOptions[axis.name] || ""
            const priceInfo = axisPriceDisplay.get(axis.name)
            const colourFills = isColourAxisName(axis.name) ? swatchFillsFor(axis.values) : null
            return (
              <fieldset
                key={axis.name}
                className={styles.optionGroup}
                data-testid={`option-group-${axis.name.toLowerCase()}`}
              >
                <div className={styles.optionHead}>
                  <legend className={styles.optionLegend}>
                    {axis.name}:
                    <span className={styles.optionCurrent}>{currentVal}</span>
                  </legend>
                  {isSizeAxis && detail.template.size_chart && (
                    <button
                      type="button"
                      className={styles.sizeChartTrigger}
                      onClick={() => setSizeChartOpen(true)}
                      data-testid="open-size-chart"
                    >
                      <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21.3 15.3a2.4 2.4 0 0 1 0 3.4l-2.6 2.6a2.4 2.4 0 0 1-3.4 0L2.7 8.7a2.41 2.41 0 0 1 0-3.4l2.6-2.6a2.41 2.41 0 0 1 3.4 0Z" /><path d="m14.5 12.5 2-2" /><path d="m11.5 9.5 2-2" /><path d="m8.5 6.5 2-2" /><path d="m17.5 15.5 2-2" /></svg>
                      <span>Size guide</span>
                    </button>
                  )}
                </div>

                {colourFills ? (
                  <ColourSwatchGroup
                    axisName={axis.name}
                    values={axis.values}
                    fills={colourFills}
                    selected={currentVal}
                    isAvailable={(val) => isOptionValueAvailable(axis.name, val)}
                    priceLabelFor={(val) => {
                      const p = priceInfo?.differs ? priceInfo.priceByValue.get(val) : undefined
                      return p !== undefined ? formatPriceUsd(p) : null
                    }}
                    onSelect={(val) =>
                      setSelectedOptions((prev) => ({ ...prev, [axis.name]: val }))
                    }
                  />
                ) : (
                <div
                  className={styles.optionButtons}
                  role="radiogroup"
                  aria-label={axis.name}
                >
                  {axis.values.map((val) => {
                    const isSelected = currentVal === val
                    const available = isOptionValueAvailable(axis.name, val)
                    const optPrice = priceInfo?.differs
                      ? priceInfo.priceByValue.get(val)
                      : undefined
                    return (
                      <button
                        key={val}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        disabled={!available}
                        className={[
                          styles.optBtn,
                          isSelected ? styles.optBtnSelected : "",
                          !available ? styles.optBtnSoldOut : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        onClick={() =>
                          setSelectedOptions((prev) => ({ ...prev, [axis.name]: val }))
                        }
                      >
                        <span>{val}</span>
                        {optPrice !== undefined && (
                          <span className={styles.optBtnPrice} data-testid="option-price">
                            {formatPriceUsd(optPrice)}
                          </span>
                        )}
                      </button>
                    )
                  })}
                </div>
                )}
              </fieldset>
            )
          })}
        </div>
      )}

      {hasPhotoField && (
        <div className={styles.guideRow}>
          <button
            type="button"
            className={styles.sizeChartTrigger}
            onClick={() => setPhotoGuideOpen(true)}
            data-testid="open-photo-guidelines"
          >
            <span>Photo guidelines</span>
          </button>
        </div>
      )}

      {!selectedVariant && (
        <p className={styles.errorAlert} role="alert" data-testid="missing-variant-error">
          This option combination is currently unavailable. Choose another option.
        </p>
      )}
    </div>
  )

  const bottomBuyBlock = (
    <div className={styles.buyBottom}>
      {isApparel && GroupOrderComp && (
        <GroupOrderComp
          optionAxes={optionAxes}
          selectedOptions={selectedOptions}
          rows={groupRows}
          onRowsChange={setGroupRows}
          findVariant={findVariant}
        />
      )}

      <div className={styles.buyActions} ref={mainCtaRef}>
        {isPersonalised && (
          <p className={styles.proofNote} data-testid="proof-check-note">
            <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={styles.proofIcon} aria-hidden="true"><circle cx="12" cy="12" r="10" /><path d="m9 12 2 2 4-4" /></svg>
            <span>
              Check spelling, dates and photo placement. We print exactly what you see.
            </span>
          </p>
        )}

        {actionError && (
          <p className={styles.errorAlert} role="alert" data-testid="add-to-cart-error">
            {actionError}
          </p>
        )}

        <div className={styles.qtyActionRow}>
          <div className={styles.qtyStepper} role="group" aria-label="Quantity">
            <button
              type="button"
              className={styles.qtyBtn}
              aria-label="Decrease quantity"
              disabled={quantity <= 1}
              onClick={() => setQuantity((q) => Math.max(1, q - 1))}
            >
              <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14" /></svg>
            </button>
            <span className={styles.qtyValue} data-testid="product-quantity">
              {quantity}
            </span>
            <button
              type="button"
              className={styles.qtyBtn}
              aria-label="Increase quantity"
              disabled={quantity >= MAX_LINE_QUANTITY}
              onClick={() => setQuantity((q) => Math.min(MAX_LINE_QUANTITY, q + 1))}
            >
              <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14" /><path d="M12 5v14" /></svg>
            </button>
          </div>

          <Button
            variant="primary"
            size="lg"
            fullWidth
            className={styles.buyCtaBtn}
            loading={submitting}
            disabled={!selectedVariant?.available}
            iconLeft={<svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z" /><path d="M3 6h18" /><path d="M16 10a4 4 0 0 1-8 0" /></svg>}
            onClick={() => void handleAddToCart()}
            data-testid="add-to-cart"
          >
            {addButtonLabel}
          </Button>

          <div className={styles.buyIconActions}>
            <WishlistButton
              productId={detail.product.id}
              productTitle={detail.product.title}
              className={styles.buyWishlistBtn}
            />
            {shareSlot}
          </div>
        </div>

        <p className={styles.deliveryOneLine} data-testid="delivery-one-line">
          <svg
            width={16}
            height={16}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            className={styles.deliveryOneLineIcon}
            aria-hidden="true"
          >
            <path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2" />
            <path d="M15 18H9" />
            <path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14" />
            <circle cx="17" cy="18" r="2" />
            <circle cx="7" cy="18" r="2" />
          </svg>
          <span>{oneLineDeliveryText}</span>
        </p>
      </div>

      {/* T15 Section 5 item 4: consistent order below buy button on every width:
          1) one delivery line, 2) quantity price breaks, 3) guarantee, 4) description */}
      {qtyBreakTiers.length > 0 && displayPrice !== null && (
        <div className={styles.qtyBreaksCard} data-testid="quantity-breaks">
          <p className={styles.qtyBreaksTitle}>
            Buying more? Save up to {Math.max(...qtyBreakTiers.map((t) => t.percent_off))}%
          </p>
          <table className={styles.qtyBreaksTable}>
            <thead>
              <tr>
                <th scope="col">Quantity</th>
                <th scope="col">Price each</th>
                <th scope="col">Savings</th>
              </tr>
            </thead>
            <tbody>
              {qtyBreakTiers.map((tier) => {
                const isActive = activeBreakTier?.min_qty === tier.min_qty
                const unitPrice = computeTierUnitPrice(displayPrice, tier.percent_off)
                return (
                  <tr
                    key={tier.min_qty}
                    className={isActive ? styles.qtyBreakActive : undefined}
                    data-active={isActive ? "true" : "false"}
                    data-testid={`qty-break-row-${tier.min_qty}`}
                  >
                    <td>{tier.min_qty}+ items</td>
                    <td>{formatPriceUsd(unitPrice)} each</td>
                    <td>Save {tier.percent_off}%</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {guaranteeAndPoliciesSlot && (
        <div className={styles.guaranteeSection} data-testid="guarantee-section">
          {guaranteeAndPoliciesSlot}
        </div>
      )}

      {descriptionSlot && (
        <div className={styles.descriptionSection} data-testid="product-description">
          {descriptionSlot}
        </div>
      )}

      <div className={styles.accordionsStack} data-testid="product-detail-accordions">
        <ProductAccordionSection
          idKey="delivery"
          title="Delivery options"
          summary={
            activeDeliveryOption && activeDeliveryOption.price > 0
              ? `From ${formatPriceUsd(activeDeliveryOption.price)}`
              : null
          }
          open={Boolean(openAccordions["delivery"])}
          onToggle={() => toggleAccordion("delivery")}
        >
          {needsInteractiveDelivery && DeliveryComp ? (
            <DeliveryComp
              estimate={activeDelivery}
              selectedMethodCode={selectedShippingCode}
              onSelectMethod={handleSelectShippingMethod}
              returnsEligibilityLine={returnsPolicy?.eligibilityLine ?? returnsStatement}
              onTimeShare={deliveryOnTimeShare}
            />
          ) : (
            <div
              onClick={(e) => {
                const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>(
                  "[data-shipping-option]"
                )
                const code = btn?.getAttribute("data-shipping-option")
                if (code === "standard" || code === "premium") {
                  handleSelectShippingMethod(code)
                }
              }}
            >
              {deliveryEstimateSlot}
            </div>
          )}
        </ProductAccordionSection>

        {(paymentOptionsSlot || showExpressArea || (payLaterCfg && payLaterAmount !== null)) && (
          <ProductAccordionSection
            idKey="payments"
            title="Payment options"
            open={Boolean(openAccordions["payments"])}
            onToggle={() => toggleAccordion("payments")}
          >
            <div className={styles.paymentsAccordionBody}>
              {payLaterCfg && payLaterAmount !== null && (
                <p className={styles.payLaterLine} data-testid="pay-later-message">
                  Pay in {payLaterCfg.installments} interest-free payments of{" "}
                  <strong>{formatPriceUsd(payLaterAmount)}</strong> with {payLaterCfg.provider}.
                </p>
              )}
              <ExpressCheckoutButtons
                showExpressStripe={showExpressStripe}
                showExpressPayPal={showExpressPayPal}
              />
              {paymentOptionsSlot}
            </div>
          </ProductAccordionSection>
        )}
      </div>

      {siblingsSlot}
    </div>
  )

  return (
    <div className={styles.wrapper}>
      {isPersonalised && personaliserConfig ? (
        <section
          ref={personaliserSectionRef}
          className={styles.heroPersonalised}
          aria-label="Product purchase and personalization"
          data-testid="personaliser-section"
        >
          {!pzReady && stagePlaceholder}

          {(pzTotalSlides > 1 || previewCaptionNode) && (
            <div
              className={styles.pzGalleryBar}
              data-testid="personalised-gallery-controls"
              data-showing-photo={activePzPhoto ? "true" : "false"}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft") {
                  e.preventDefault()
                  setPzSlideIndex((prev) => (prev - 1 + pzTotalSlides) % pzTotalSlides)
                } else if (e.key === "ArrowRight") {
                  e.preventDefault()
                  setPzSlideIndex((prev) => (prev + 1) % pzTotalSlides)
                }
              }}
            >
              {activePzPhoto && (
                <div className={styles.pzPhotoOverlay}>
                  <StoreImage
                    src={activePzPhoto.url}
                    alt={activePzPhoto.alt}
                    width={800}
                    height={800}
                    className={styles.pzPhotoImg}
                  />
                  <button
                    type="button"
                    className={styles.pzZoomBtn}
                    onClick={() => setPzZoomOpen(true)}
                    aria-label="Zoom product photo"
                    data-testid="gallery-zoom-open"
                  >
                    <span>Zoom</span>
                  </button>
                </div>
              )}
              {previewCaptionNode}
              {pzTotalSlides > 1 && (
              <div className={styles.pzThumbStrip} role="group" aria-label="Product gallery views">
                <button
                  type="button"
                  className={[
                    styles.pzThumbBtn,
                    pzSlideIndex === 0 ? styles.pzThumbBtnActive : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  aria-pressed={pzSlideIndex === 0}
                  onClick={() => setPzSlideIndex(0)}
                  data-testid="gallery-slide-live"
                >
                  <span>Live preview</span>
                </button>
                {pzExtraSlides.map((slide, idx) => {
                  const slideIdx = idx + 1
                  return (
                    <button
                      key={slide.id}
                      type="button"
                      className={[
                        styles.pzThumbBtn,
                        pzSlideIndex === slideIdx ? styles.pzThumbBtnActive : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      aria-label={`Show product photo ${slideIdx + 1} of ${pzTotalSlides}`}
                      aria-pressed={pzSlideIndex === slideIdx}
                      onClick={() => setPzSlideIndex(slideIdx)}
                    >
                      {pzMounted ? (
                        <StoreImage
                          src={
                            /^\/img\/.+\.(?:jpe?g|png|webp)$/i.test(slide.url) && !slide.url.includes("?")
                              ? `${slide.url}?w=96`
                              : slide.url
                          }
                          alt={slide.alt}
                          width={56}
                          height={56}
                          className={styles.pzThumbImg}
                        />
                      ) : (
                        <span className={styles.pzThumbImg} aria-hidden="true" />
                      )}
                    </button>
                  )
                })}
                <span className={styles.pzCounter} data-testid="gallery-counter" aria-live="polite">
                  {pzSlideIndex + 1} / {pzTotalSlides}
                </span>
                <div className={styles.pzArrows}>
                  <button
                    type="button"
                    className={styles.pzArrowBtn}
                    aria-label="Previous product view"
                    data-testid="gallery-prev"
                    onClick={() =>
                      setPzSlideIndex((prev) => (prev - 1 + pzTotalSlides) % pzTotalSlides)
                    }
                  >
                    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
                  </button>
                  <button
                    type="button"
                    className={styles.pzArrowBtn}
                    aria-label="Next product view"
                    data-testid="gallery-next"
                    onClick={() => setPzSlideIndex((prev) => (prev + 1) % pzTotalSlides)}
                  >
                    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
                  </button>
                </div>
              </div>
              )}
            </div>
          )}

          {topBuyBlock}

          {pzMounted && PersonalizerComp && (
            <PersonalizerComp
              ref={pzRef}
              config={personaliserConfig}
              printArea={detail.template.print_area}
              initialData={reorderInitialData}
              sampleValues={detail.design.sample_values}
              variantOptions={selectedVariant?.options ?? selectedOptions}
              baseImage={detail.product.thumbnail}
              integrated
              onReady={() => {
                setPzReady(true)
                setPzVersion((v) => v + 1)
                if (pendingFocusPersonaliserRef.current) {
                  pendingFocusPersonaliserRef.current = false
                  window.requestAnimationFrame(() => {
                    pzRef.current?.focusFirstMissing()
                  })
                }
              }}
              onChange={(next) => {
                pzStateRef.current = next
                setPzComplete(next.valid)
                setPzVersion((v) => v + 1)
                if (next.valid) setActionError(null)
              }}
            />
          )}

          {bottomBuyBlock}
        </section>
      ) : (
        <div className={styles.hero}>
          <div className={styles.mediaCol}>
            {GalleryComp ? (
              <GalleryComp title={detail.product.title} slides={gallerySlides} />
            ) : gallerySlides[0] ? (
              <StoreImage
                src={gallerySlides[0].url}
                alt={gallerySlides[0].alt || detail.product.title}
                width={640}
                height={640}
                priority
              />
            ) : null}
            {previewCaptionNode}
          </div>

          <div className={styles.buyCol}>
            {topBuyBlock}
            {bottomBuyBlock}
          </div>
        </div>
      )}

      {pzZoomOpen && activePzPhoto && PzZoomComp && (
        <PzZoomComp
          title={detail.product.title}
          url={activePzPhoto.url}
          alt={activePzPhoto.alt}
          slideNumber={pzSlideIndex + 1}
          totalSlides={pzTotalSlides}
          onClose={() => setPzZoomOpen(false)}
          onPrev={() => setPzSlideIndex((prev) => (prev - 1 + pzTotalSlides) % pzTotalSlides)}
          onNext={() => setPzSlideIndex((prev) => (prev + 1) % pzTotalSlides)}
        />
      )}

      {sizeChartOpen && detail.template.size_chart && SizeChartComp && (
        <SizeChartComp
          open={sizeChartOpen}
          onClose={() => setSizeChartOpen(false)}
          productName={detail.template.name}
          chart={detail.template.size_chart}
        />
      )}

      {photoGuideOpen && PhotoGuideComp && (
        <PhotoGuideComp
          open={photoGuideOpen}
          onClose={() => setPhotoGuideOpen(false)}
          minWidthPx={minPhotoWidthPx}
          minHeightPx={minPhotoHeightPx}
        />
      )}

      {showStickyBar && StickyComp && (
        <StickyComp
          productId={detail.product.id}
          productTitle={detail.product.title}
          variantTitle={selectedVariant?.title || detail.product.title}
          configuredTotal={configuredTotal}
          totalQuantity={totalItemsCount}
          isPersonalised={isPersonalised}
          productThumbnail={detail.product.thumbnail}
          getPreviewSvg={getPreviewSvg}
          previewVersion={pzVersion}
          needsPersonalise={stickyNeedsPersonalise}
          submitting={submitting}
          available={Boolean(selectedVariant?.available)}
          addButtonLabel={addButtonLabel}
          onPersonalise={() => pzRef.current?.focusFirstMissing()}
          onAddToCart={() => void handleAddToCart()}
        />
      )}
    </div>
  )
}
