"use client"

import { MAX_LINE_QUANTITY } from "@pod-store/personalizer"
import { AlertTriangle, Minus, Pencil, Plus, Trash2 } from "lucide-react"
import Link from "next/link"
import type { EnrichedCartItem } from "@/lib/cart-server"
import { formatPriceUsd } from "@/lib/filters"
import { StoreImage } from "@/ui/StoreImage"
import styles from "./CartLineItem.module.css"

export interface CartLineItemProps {
  item: EnrichedCartItem
  disabled?: boolean
  onQuantityChange: (lineId: string, quantity: number) => void
  onRemove: (lineId: string) => void
  onEdit?: (item: EnrichedCartItem) => void
  onNavigate?: () => void
}

export function CartLineItem({
  item,
  disabled = false,
  onQuantityChange,
  onRemove,
  onEdit,
  onNavigate,
}: CartLineItemProps) {
  return (
    <article className={styles.item} data-testid="cart-line-item" data-line-id={item.id}>
      <div className={styles.media}>
        {item.preview_svg ? (
          <div
            className={styles.mediaSvg}
            data-testid="cart-personalised-preview"
            dangerouslySetInnerHTML={{ __html: item.preview_svg }}
          />
        ) : item.thumbnail ? (
          <StoreImage
            src={item.thumbnail}
            alt={item.title}
            width={160}
            height={160}
            className={styles.mediaImg}
          />
        ) : (
          <div className={styles.mediaFallback}>{item.title}</div>
        )}
      </div>

      <div className={styles.content}>
        <div className={styles.topRow}>
          <Link
            href={item.product_href}
            className={styles.titleLink}
            onClick={onNavigate}
          >
            {item.title}
          </Link>
          <span className={styles.linePrice}>{formatPriceUsd(item.line_total)}</span>
        </div>

        {item.variant_title && <p className={styles.variant}>{item.variant_title}</p>}

        {item.answers.length > 0 && (
          <dl className={styles.answers} data-testid="cart-line-answers">
            {item.answers.map((ans) => (
              <div key={ans.fieldId} className={styles.answerRow}>
                <dt className={styles.answerLabel}>{ans.label}:</dt>
                <dd className={styles.answerValue}>{ans.value}</dd>
              </div>
            ))}
          </dl>
        )}

        {item.low_resolution && (
          <p className={styles.variant} role="status" data-testid="cart-line-low-res">
            <AlertTriangle size={14} aria-hidden="true" /> Photo resolution is lower than recommended and may print soft.
          </p>
        )}

        <div className={styles.controls}>
          <div className={styles.stepper} role="group" aria-label={`Quantity for ${item.title}`}>
            <button
              type="button"
              className={styles.stepBtn}
              aria-label={`Decrease quantity for ${item.title}`}
              disabled={disabled || item.quantity <= 1}
              onClick={() => onQuantityChange(item.id, item.quantity - 1)}
            >
              <Minus size={14} aria-hidden="true" />
            </button>
            <span className={styles.qtyVal} data-testid="cart-item-qty">
              {item.quantity}
            </span>
            <button
              type="button"
              className={styles.stepBtn}
              aria-label={`Increase quantity for ${item.title}`}
              disabled={disabled || item.quantity >= MAX_LINE_QUANTITY}
              onClick={() => onQuantityChange(item.id, item.quantity + 1)}
            >
              <Plus size={14} aria-hidden="true" />
            </button>
          </div>

          {item.is_personalised && item.personaliser_config && onEdit && (
            <button
              type="button"
              className={styles.actionBtn}
              disabled={disabled}
              onClick={() => onEdit(item)}
              data-testid="cart-edit-personalisation"
            >
              <Pencil size={14} aria-hidden="true" />
              <span>Edit</span>
            </button>
          )}

          <button
            type="button"
            className={[styles.actionBtn, styles.removeBtn].join(" ")}
            disabled={disabled}
            onClick={() => onRemove(item.id)}
            data-testid="cart-remove-item"
          >
            <Trash2 size={14} aria-hidden="true" />
            <span>Remove</span>
          </button>
        </div>
      </div>
    </article>
  )
}
