"use client"

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import type { EnrichedCart, EnrichedCartItem } from "@/lib/cart-server"

export interface AddCartLineInput {
  variant_id: string
  quantity: number
  metadata?: Record<string, unknown>
}

export interface RemovedCartItemSnapshot {
  variant_id: string
  quantity: number
  title: string
  metadata?: Record<string, unknown>
}

interface CartContextValue {
  cart: EnrichedCart | null
  loading: boolean
  mutating: boolean
  error: string | null
  loadError: string | null
  drawerOpen: boolean
  openDrawer: () => void
  closeDrawer: () => void
  refreshCart: () => Promise<void>
  addItems: (
    items: AddCartLineInput[],
    options?: { openDrawer?: boolean; preferredShippingCode?: "standard" | "premium" }
  ) => Promise<{ ok: true; cart: EnrichedCart } | { ok: false; error: string }>
  updateItem: (
    lineId: string,
    patch: { quantity?: number; metadata?: Record<string, unknown> }
  ) => Promise<{ ok: true; cart: EnrichedCart } | { ok: false; error: string }>
  removeItem: (lineId: string) => Promise<void>
  undoRemove: () => Promise<void>
  dismissUndo: () => void
  lastRemoved: RemovedCartItemSnapshot | null
  editingItem: EnrichedCartItem | null
  startEditing: (item: EnrichedCartItem) => void
  closeEditing: () => void
}

const CartContext = createContext<CartContextValue | null>(null)

/**
 * Serialises cart mutations per browser (using Web Locks across tabs when available
 * plus an in-process promise chain) so two first-time adds in parallel end in one cart (A22).
 */
export function createCartMutationSerializer() {
  let chain: Promise<unknown> = Promise.resolve()

  return function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const runWithBrowserLock = (): Promise<T> => {
      if (
        typeof navigator !== "undefined" &&
        navigator.locks &&
        typeof navigator.locks.request === "function"
      ) {
        return navigator.locks.request("pod-store-cart-mutation", async () => task()) as Promise<T>
      }
      return task()
    }

    const next = chain.then(runWithBrowserLock, runWithBrowserLock)
    chain = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }
}

export function CartProvider({
  initialCart = null,
  children,
}: {
  initialCart?: EnrichedCart | null
  children: ReactNode
}) {
  const [cart, setCart] = useState<EnrichedCart | null>(initialCart)
  const [loading, setLoading] = useState(initialCart === null)
  const [mutating, setMutating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [lastRemoved, setLastRemoved] = useState<RemovedCartItemSnapshot | null>(null)
  const [editingItem, setEditingItem] = useState<EnrichedCartItem | null>(null)
  const enqueueRef = useRef(createCartMutationSerializer())

  const refreshCart = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch("/api/cart", { cache: "no-store" })
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: string }
        setLoadError(json.error || "Could not load your cart. Please retry.")
        return
      }
      const json = (await res.json()) as { cart?: EnrichedCart }
      if (json.cart) {
        setCart(json.cart)
        setLoadError(null)
      }
    } catch {
      setLoadError("Could not reach the cart service. Please retry.")
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refreshCart()
  }, [refreshCart])

  const openDrawer = useCallback(() => setDrawerOpen(true), [])
  const closeDrawer = useCallback(() => setDrawerOpen(false), [])
  const dismissUndo = useCallback(() => setLastRemoved(null), [])
  const startEditing = useCallback((item: EnrichedCartItem) => setEditingItem(item), [])
  const closeEditing = useCallback(() => setEditingItem(null), [])

  const addItems = useCallback(
    async (
      items: AddCartLineInput[],
      options: { openDrawer?: boolean; preferredShippingCode?: "standard" | "premium" } = {
        openDrawer: true,
      }
    ): Promise<{ ok: true; cart: EnrichedCart } | { ok: false; error: string }> => {
      return enqueueRef.current(async () => {
        setMutating(true)
        setError(null)
        try {
          const { addCartItemsApi } = await import("./cart-api")
          const result = await addCartItemsApi(items, options.preferredShippingCode)
          if (!result.ok) {
            setError(result.error)
            return result
          }
          setCart(result.cart)
          setLoadError(null)
          setLastRemoved(null)
          if (options.openDrawer !== false) {
            setDrawerOpen(true)
          }
          return result
        } finally {
          setMutating(false)
        }
      })
    },
    []
  )

  const updateItem = useCallback(
    async (
      lineId: string,
      patch: { quantity?: number; metadata?: Record<string, unknown> }
    ): Promise<{ ok: true; cart: EnrichedCart } | { ok: false; error: string }> => {
      return enqueueRef.current(async () => {
        setMutating(true)
        setError(null)
        try {
          const { updateCartItemApi } = await import("./cart-api")
          const result = await updateCartItemApi(lineId, patch)
          if (!result.ok) {
            setError(result.error)
            return result
          }
          setCart(result.cart)
          setLoadError(null)
          return result
        } finally {
          setMutating(false)
        }
      })
    },
    []
  )

  const removeItem = useCallback(async (lineId: string) => {
    await enqueueRef.current(async () => {
      setMutating(true)
      setError(null)
      try {
        const { removeCartItemApi } = await import("./cart-api")
        const result = await removeCartItemApi(lineId)
        if (!result.ok) {
          setError(result.error)
          return
        }
        setCart(result.cart)
        setLoadError(null)
        if (result.removedItem?.variant_id) {
          setLastRemoved(result.removedItem)
        }
      } finally {
        setMutating(false)
      }
    })
  }, [])

  const undoRemove = useCallback(async () => {
    if (!lastRemoved) return
    const snapshot = lastRemoved
    setLastRemoved(null)
    await addItems(
      [
        {
          variant_id: snapshot.variant_id,
          quantity: snapshot.quantity,
          ...(snapshot.metadata ? { metadata: snapshot.metadata } : {}),
        },
      ],
      { openDrawer: false }
    )
  }, [lastRemoved, addItems])

  const value = useMemo<CartContextValue>(
    () => ({
      cart,
      loading,
      mutating,
      error,
      loadError,
      drawerOpen,
      openDrawer,
      closeDrawer,
      refreshCart,
      addItems,
      updateItem,
      removeItem,
      undoRemove,
      dismissUndo,
      lastRemoved,
      editingItem,
      startEditing,
      closeEditing,
    }),
    [
      cart,
      loading,
      mutating,
      error,
      loadError,
      drawerOpen,
      openDrawer,
      closeDrawer,
      refreshCart,
      addItems,
      updateItem,
      removeItem,
      undoRemove,
      dismissUndo,
      lastRemoved,
      editingItem,
      startEditing,
      closeEditing,
    ]
  )

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>
}

export function useCart(): CartContextValue {
  const ctx = useContext(CartContext)
  if (!ctx) {
    throw new Error("useCart must be used inside CartProvider")
  }
  return ctx
}

export function useOptionalCart(): CartContextValue | null {
  return useContext(CartContext)
}
