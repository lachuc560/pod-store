import type { EnrichedCart } from "@/lib/cart-server"
import type { AddCartLineInput, RemovedCartItemSnapshot } from "./CartContext"

export async function addCartItemsApi(
  items: AddCartLineInput[],
  preferredShippingCode?: "standard" | "premium"
): Promise<{ ok: true; cart: EnrichedCart } | { ok: false; error: string }> {
  try {
    const res = await fetch("/api/cart/items", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        items,
        ...(preferredShippingCode ? { preferred_shipping_code: preferredShippingCode } : {}),
      }),
    })
    const json = (await res.json().catch(() => ({}))) as {
      cart?: EnrichedCart
      error?: string
    }
    if (!res.ok || !json.cart) {
      return { ok: false, error: json.error || "Could not add item to cart." }
    }
    return { ok: true, cart: json.cart }
  } catch {
    return { ok: false, error: "Could not reach the cart service. Please try again." }
  }
}

export async function updateCartItemApi(
  lineId: string,
  patch: { quantity?: number; metadata?: Record<string, unknown> }
): Promise<{ ok: true; cart: EnrichedCart } | { ok: false; error: string }> {
  try {
    const res = await fetch(`/api/cart/items/${encodeURIComponent(lineId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    })
    const json = (await res.json().catch(() => ({}))) as {
      cart?: EnrichedCart
      error?: string
    }
    if (!res.ok || !json.cart) {
      return { ok: false, error: json.error || "Could not update cart item." }
    }
    return { ok: true, cart: json.cart }
  } catch {
    return { ok: false, error: "Could not update cart item. Please try again." }
  }
}

export async function removeCartItemApi(lineId: string): Promise<
  | { ok: true; cart: EnrichedCart; removedItem: RemovedCartItemSnapshot | null }
  | { ok: false; error: string }
> {
  try {
    const res = await fetch(`/api/cart/items/${encodeURIComponent(lineId)}`, {
      method: "DELETE",
    })
    const json = (await res.json().catch(() => ({}))) as {
      cart?: EnrichedCart
      removedItem?: RemovedCartItemSnapshot | null
      error?: string
    }
    if (!res.ok || !json.cart) {
      return { ok: false, error: json.error || "Could not remove item from cart." }
    }
    return { ok: true, cart: json.cart, removedItem: json.removedItem ?? null }
  } catch {
    return { ok: false, error: "Could not remove item. Please try again." }
  }
}
