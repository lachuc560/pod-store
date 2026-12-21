"use client"

import { useEffect, useRef } from "react"
import { formatPriceUsd } from "@/lib/format"
import { Button } from "@/ui/Button"
import { StoreImage } from "@/ui/StoreImage"
import { WishlistButton } from "@/ui/WishlistButton"
import styles from "./StickyBuyBar.module.css"

export interface StickyBuyBarProps {
  productId: string
  productTitle: string
  variantTitle: string
  configuredTotal: number | null
  totalQuantity: number
  isPersonalised?: boolean
  productThumbnail?: string | null
  getPreviewSvg?: () => SVGSVGElement | null
  previewVersion?: number
  needsPersonalise: boolean
  submitting: boolean
  available: boolean
  addButtonLabel: string
  onPersonalise: () => void
  onAddToCart: () => void
}

export function StickyBuyBar({
  productId,
  productTitle,
  variantTitle,
  configuredTotal,
  totalQuantity,
  isPersonalised = false,
  productThumbnail = null,
  getPreviewSvg,
  previewVersion = 0,
  needsPersonalise,
  submitting,
  available,
  addButtonLabel,
  onPersonalise,
  onAddToCart,
}: StickyBuyBarProps) {
  const barRef = useRef<HTMLDivElement>(null)
  const thumbHostRef = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const el = barRef.current
    if (!el || typeof document === "undefined") return
    const syncOffset = () => {
      const h = Math.ceil(el.getBoundingClientRect().height)
      document.documentElement.style.setProperty("--pod-sticky-bar-offset", `${h}px`)
    }
    syncOffset()
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncOffset) : null
    ro?.observe(el)
    return () => {
      ro?.disconnect()
      document.documentElement.style.setProperty("--pod-sticky-bar-offset", "0px")
    }
  }, [])

  useEffect(() => {
    if (!isPersonalised || !getPreviewSvg) return
    const host = thumbHostRef.current
    if (!host) return
    const cloned = getPreviewSvg()
    if (!cloned) return
    cloned.setAttribute("class", styles.stickyThumbSvg)
    host.replaceChildren(cloned)
  }, [isPersonalised, getPreviewSvg, previewVersion])

  const subtitle =
    totalQuantity > 1
      ? `Qty ${totalQuantity}, ${variantTitle || productTitle}`
      : variantTitle || productTitle

  return (
    <div
      ref={barRef}
      className={styles.stickyBar}
      role="region"
      aria-label="Quick purchase bar"
      data-testid="sticky-buy-bar"
    >
      <div className={styles.stickyMeta}>
        {configuredTotal !== null && (
          <span className={styles.stickyPrice} data-testid="sticky-total-price">
            {formatPriceUsd(configuredTotal)}
          </span>
        )}
        <span className={styles.stickyVariant}>{subtitle}</span>
      </div>
      <div className={styles.stickyActions}>
        {isPersonalised && (
          <span
            className={styles.stickyThumbWrap}
            aria-label="Current live preview"
            data-testid="sticky-preview-thumb"
          >
            <span ref={thumbHostRef} className={styles.stickyThumbHost}>
              {productThumbnail ? (
                <StoreImage
                  src={productThumbnail}
                  alt={productTitle}
                  width={40}
                  height={40}
                  sizes="40px"
                  className={styles.stickyThumbImg}
                />
              ) : null}
            </span>
          </span>
        )}
        <WishlistButton productId={productId} productTitle={productTitle} />
        {needsPersonalise ? (
          <Button
            variant="primary"
            size="md"
            onClick={onPersonalise}
            data-testid="sticky-personalise-cta"
          >
            Personalize
          </Button>
        ) : (
          <Button
            variant="primary"
            size="md"
            loading={submitting}
            disabled={!available}
            onClick={onAddToCart}
            data-testid="sticky-add-to-cart"
          >
            {addButtonLabel}
          </Button>
        )}
      </div>
    </div>
  )
}
