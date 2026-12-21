import { deepEqualObj, isPresent } from "@medusajs/framework/utils"
import { MAX_LINE_QUANTITY } from "@pod-store/personalizer"

export interface ExistingLineForMerge {
  id: string
  variant_id?: string | null
  quantity: number
  is_custom_price?: boolean | null
  metadata?: Record<string, unknown> | null
}

function metadataMatchesForMerge(
  a: Record<string, unknown> | null | undefined,
  b: Record<string, unknown> | null | undefined
): boolean {
  return (!isPresent(a) && !isPresent(b)) || deepEqualObj(a ?? {}, b ?? {})
}

/**
 * Mirrors Medusa's add-to-cart merge rule (core-flows findMatchingLineItem): a new item
 * joins an existing line with the same variant and equal metadata when that line has no
 * custom price. Returns the first line whose quantity after the add would exceed the
 * per-line cap, or null. Items in the same batch that merge into each other are summed.
 */
export function findMergedQuantityOverCap(
  existing: ExistingLineForMerge[],
  adding: Array<{ variant_id: string; quantity: number; metadata?: Record<string, unknown> }>,
  cap = MAX_LINE_QUANTITY
): { variant_id: string; quantity: number } | null {
  const lines = existing.map((l) => ({ ...l }))
  const pending: Array<{ variant_id: string; quantity: number; metadata?: Record<string, unknown> }> = []
  for (const item of adding) {
    const target = lines.find(
      (l) =>
        l.variant_id === item.variant_id &&
        !l.is_custom_price &&
        metadataMatchesForMerge(l.metadata, item.metadata)
    )
    if (target) {
      target.quantity = Number(target.quantity || 0) + item.quantity
      if (target.quantity > cap) return { variant_id: item.variant_id, quantity: target.quantity }
      continue
    }
    const sameBatch = pending.find(
      (p) => p.variant_id === item.variant_id && metadataMatchesForMerge(p.metadata, item.metadata)
    )
    if (sameBatch) {
      sameBatch.quantity += item.quantity
      if (sameBatch.quantity > cap) return { variant_id: item.variant_id, quantity: sameBatch.quantity }
      continue
    }
    pending.push({ ...item })
  }
  return null
}
