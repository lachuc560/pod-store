import {
  type CardDeliverySummaryInput,
  formatCardDeliveryLine,
  productHref,
} from "@/lib/filters"
import type { ProductBadge, ProductColourSwatch } from "@/lib/search"
import { Price } from "./Price"
import styles from "./ProductCard.module.css"
import { Rating } from "./Rating"
import { StoreImage } from "./StoreImage"
import { WishlistButton } from "./WishlistButton"

export interface ProductCardItem {
  id: string
  handle: string
  title: string
  price_min: number
  /** Highest variant price, when the catalogue carries it. Absent means only `price_min` is known. */
  price_max?: number | null
  compare_at_price?: number | null
  ship_from?: string[] | string | null
  thumbnail?: string | null
  hover_image?: string | null
  is_personalised?: boolean
  demo?: boolean
  badge?: ProductBadge | null
  colour_swatches?: ProductColourSwatch[] | null
  option_hint?: string | null
  delivery_estimate?: CardDeliverySummaryInput | null
  rating?: number | null
  review_count?: number | null
  rating_avg?: number | null
  rating_count?: number | null
}

export interface ProductCardProps {
  product: ProductCardItem
  isPersonalised?: boolean
  priorityImage?: boolean
  reserveRatingSlot?: boolean
  freeShippingThreshold?: number | null
  hideWishlist?: boolean
}

const MAX_VISIBLE_SWATCHES = 5

/**
 * True when the product sells at more than one price, so the card's price is a "From" price.
 * Only a real `price_max` above `price_min` counts; a missing or equal value means one price.
 */
export function hasPriceRange(priceMin: number, priceMax: number | null | undefined): boolean {
  return (
    typeof priceMax === "number" &&
    Number.isFinite(priceMax) &&
    Number.isFinite(priceMin) &&
    Math.round(priceMax * 100) > Math.round(priceMin * 100)
  )
}

function resolveCardBadge(product: ProductCardItem): ProductBadge | null {
  if (product.badge && product.badge.label) {
    return product.badge
  }
  if (product.demo) {
    return { kind: "sample", label: "Sample design" }
  }
  return null
}

function badgeStyleForKind(kind: ProductBadge["kind"]): string {
  switch (kind) {
    case "bestseller":
    case "seasonal":
      return styles.badgeAccent
    case "popular":
    case "new":
      return styles.badgeDark
    case "sample":
      return styles.badgeNeutral
  }
}

export function ProductCard({
  product,
  isPersonalised,
  priorityImage = false,
  reserveRatingSlot = false,
  freeShippingThreshold = null,
  hideWishlist = false,
}: ProductCardProps) {
  const href = productHref(product)
  const personalised = isPersonalised ?? Boolean(product.is_personalised)
  const badge = resolveCardBadge(product)

  const ratingValue =
    typeof product.rating_avg === "number" ? product.rating_avg : (product.rating ?? null)
  const reviewCount =
    typeof product.rating_count === "number" ? product.rating_count : (product.review_count ?? 0)
  const hasRating =
    typeof ratingValue === "number" &&
    Number.isFinite(ratingValue) &&
    ratingValue > 0 &&
    typeof reviewCount === "number" &&
    reviewCount > 0

  const swatches = Array.isArray(product.colour_swatches) ? product.colour_swatches : []
  const visibleSwatches = swatches.slice(0, MAX_VISIBLE_SWATCHES)
  const overflowSwatchCount = Math.max(0, swatches.length - MAX_VISIBLE_SWATCHES)
  const optionHint =
    typeof product.option_hint === "string" && product.option_hint.trim().length > 0
      ? product.option_hint.trim()
      : null

  const hoverImage =
    typeof product.hover_image === "string" &&
    product.hover_image.trim().length > 0 &&
    product.hover_image !== product.thumbnail
      ? product.hover_image
      : null

  const deliveryLine = formatCardDeliveryLine(product.delivery_estimate, product.ship_from)
  const showFromPrice = hasPriceRange(product.price_min, product.price_max)

  return (
    <article className={styles.card} data-testid="product-card">
      <div className={styles.mediaWrap}>
        <a
          href={href}
          aria-label={product.title}
          className={styles.mediaLink}
        >
          <div className={styles.media}>
            {product.thumbnail ? (
              <StoreImage
                src={
                  priorityImage &&
                  /^\/img\/.+\.(?:jpe?g|png|webp)$/i.test(product.thumbnail) &&
                  !product.thumbnail.includes("?")
                    ? `${product.thumbnail}?w=320`
                    : product.thumbnail
                }
                alt={product.title}
                width={480}
                height={480}
                sizes="(max-width: 989px) 42vw, 220px"
                priority={priorityImage}
                className={styles.image}
              />
            ) : (
              <div className={styles.mediaFallback}>{product.title}</div>
            )}

            {hoverImage && (
              <StoreImage
                src={
                  /^\/img\/.+\.(?:jpe?g|png|webp)$/i.test(hoverImage) && !hoverImage.includes("?")
                    ? `${hoverImage}?w=320`
                    : hoverImage
                }
                alt=""
                width={480}
                height={480}
                loading="lazy"
                className={styles.hoverImage}
                data-testid="card-hover-image"
                aria-hidden="true"
              />
            )}
          </div>
        </a>

        {badge && (
          <span
            className={[styles.cardBadge, badgeStyleForKind(badge.kind)].join(" ")}
            data-testid={badge.kind === "sample" ? "sample-design-badge" : "product-card-badge"}
            data-badge-kind={badge.kind}
          >
            {badge.label}
          </span>
        )}

        {!hideWishlist && (
          <div className={styles.wishlistSlot}>
            <WishlistButton
              productId={product.id}
              productTitle={product.title}
              className={styles.wishlistBtn}
            />
          </div>
        )}

        {personalised && (
          <a
            href={`${href}#personalise`}
            className={styles.personaliseCta}
            data-testid="card-personalise-cta"
          >
            Personalize
          </a>
        )}
      </div>

      <div className={styles.body}>
        <h3 className={styles.title}>
          <a href={href} className={styles.titleLink}>
            {product.title}
          </a>
        </h3>

        {hasRating ? (
          <Rating rating={ratingValue} count={reviewCount} />
        ) : reserveRatingSlot ? (
          <div className={styles.ratingSpacer} aria-hidden="true" data-testid="rating-spacer" />
        ) : null}

        {showFromPrice ? (
          <span className={styles.priceLine} data-testid="card-price-from">
            <span className={styles.pricePrefix}>From</span>
            <Price
              price={product.price_min}
              compareAt={product.compare_at_price}
              freeShippingThreshold={freeShippingThreshold}
              size="md"
            />
          </span>
        ) : (
          <Price
            price={product.price_min}
            compareAt={product.compare_at_price}
            freeShippingThreshold={freeShippingThreshold}
            size="md"
          />
        )}

        {(visibleSwatches.length > 0 || optionHint) && (
          <div className={styles.optionsHint} data-testid="card-options-hint">
            {visibleSwatches.length > 0 && (
              <span className={styles.swatchGroup}>
                <span className={styles.srOnly}>
                  {swatches.length === 1
                    ? `1 color: ${swatches[0].label}`
                    : `${swatches.length} colors: ${swatches.map((s) => s.label).join(", ")}`}
                </span>
                {visibleSwatches.map((swatch) => (
                  <span
                    key={`${swatch.label}-${swatch.color}`}
                    className={styles.swatchDot}
                    style={{ backgroundColor: swatch.color }}
                    aria-hidden="true"
                  />
                ))}
                {overflowSwatchCount > 0 && (
                  <span className={styles.swatchOverflow} aria-hidden="true">
                    +{overflowSwatchCount}
                  </span>
                )}
              </span>
            )}
            {optionHint && <span className={styles.optionHintText}>{optionHint}</span>}
          </div>
        )}

        {deliveryLine && deliveryLine.kind === "estimate" && (
          <p className={styles.deliveryEstimate} data-testid="card-delivery-promise">
            <svg
              width={13}
              height={13}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              className={styles.deliveryIcon}
              aria-hidden="true"
            >
              <path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2m10 0H9m10 0h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.62L18.3 9.37A1 1 0 0 0 17.52 8H14" />
              <circle cx="17" cy="18" r="2" />
              <circle cx="7" cy="18" r="2" />
            </svg>
            <span>
              {deliveryLine.text}
              {deliveryLine.holidayNote && (
                <span className={styles.deliveryHoliday}>, {deliveryLine.holidayNote}</span>
              )}
            </span>
          </p>
        )}

        {deliveryLine && deliveryLine.kind === "ship_from" && (
          <p className={styles.shipFrom} data-testid="card-ship-from">
            {deliveryLine.text}
          </p>
        )}
      </div>
    </article>
  )
}
