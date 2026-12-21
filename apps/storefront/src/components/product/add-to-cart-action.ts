import type { PersonaliserConfig } from "@pod-store/personalizer"
import type { AddCartLineInput } from "@/components/CartContext"
import type { PersonalizerHandle } from "@/components/PersonalizerElement"
import { emitAnalyticsEvent } from "@/lib/analytics-client"
import type { ProductDetailPayload, ProductDetailVariant } from "@/lib/product"
import type { GroupOrderRow } from "./GroupOrderSection"

const MAX_CART_BATCH_LINES = 12

export async function runAddToCartAction(params: {
  selectedVariant: ProductDetailVariant | null
  quantity: number
  isPersonalised: boolean
  personaliserConfig: PersonaliserConfig | null | undefined
  pzHandle: PersonalizerHandle | null
  detail: ProductDetailPayload
  groupRows: GroupOrderRow[]
  findVariant: (opts: Record<string, string>) => ProductDetailVariant | null
  totalItemsCount: number
  selectedShippingCode: "standard" | "premium"
  addItems: (
    items: AddCartLineInput[],
    options?: { openDrawer?: boolean; preferredShippingCode?: "standard" | "premium" }
  ) => Promise<{ ok: true } | { ok: false; error: string }>
}): Promise<{ ok: true; clearedGroupRows: boolean } | { ok: false; error: string }> {
  const {
    selectedVariant,
    quantity,
    isPersonalised,
    personaliserConfig,
    pzHandle,
    detail,
    groupRows,
    findVariant,
    totalItemsCount,
    selectedShippingCode,
    addItems,
  } = params

  if (!selectedVariant || !selectedVariant.available) {
    return {
      ok: false,
      error: "This option combination is unavailable. Choose another option to continue.",
    }
  }

  let metadata: Record<string, unknown> | undefined
  if (isPersonalised && personaliserConfig) {
    const check = pzHandle?.validate(true)
    if (!check || !check.valid) {
      return { ok: false, error: "Complete all required personalization details above." }
    }
    metadata = {
      _template: `${detail.template.handle}@${detail.template.version}`,
      _config: check.fingerprint,
      _data: check.data,
    }
  }

  const itemsToAdd: AddCartLineInput[] = [
    {
      variant_id: selectedVariant.id,
      quantity,
      ...(metadata ? { metadata } : {}),
    },
  ]

  for (const row of groupRows) {
    const v = findVariant(row.options)
    if (!v || !v.available) {
      return {
        ok: false,
        error: "One of your extra group-order rows is sold out. Pick another size or color.",
      }
    }
    itemsToAdd.push({
      variant_id: v.id,
      quantity: row.quantity,
      ...(metadata ? { metadata } : {}),
    })
  }

  if (itemsToAdd.length > MAX_CART_BATCH_LINES) {
    return {
      ok: false,
      error: `You can add at most ${MAX_CART_BATCH_LINES} items in one group order.`,
    }
  }

  const res = await addItems(itemsToAdd, {
    openDrawer: true,
    preferredShippingCode: selectedShippingCode,
  })
  if (!res.ok) {
    return { ok: false, error: res.error }
  }

  emitAnalyticsEvent(
    {
      event_name: "add_to_cart",
      product_id: detail.product.id,
      product_handle: detail.product.handle,
      metadata: { quantity: totalItemsCount },
    },
    { requireAnalyticsConsent: false }
  )
  return { ok: true, clearedGroupRows: groupRows.length > 0 }
}
