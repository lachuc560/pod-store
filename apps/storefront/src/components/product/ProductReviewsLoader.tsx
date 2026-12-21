"use client"

import { useState, type ComponentType, type MouseEvent, type ReactNode } from "react"
import type { ProductReviewsPayload } from "@/lib/product"
import type { ProductReviewsSectionProps } from "./ProductReviewsSection"

const EMPTY: ProductReviewsPayload = {
  summary: { average: null, count: 0, breakdown: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } },
  topics: [],
  active_topic: null,
  reviews: [],
  page: 1,
  limit: 5,
  total: 0,
  has_more: false,
}

export function ProductReviewsLoader({
  productHandle,
  productTitle,
  shopReviewCount = 0,
  activeTopic = null,
  children,
}: {
  productHandle: string
  productTitle: string
  shopReviewCount?: number
  activeTopic?: string | null
  children: ReactNode
}) {
  const [Interactive, setInteractive] = useState<ComponentType<ProductReviewsSectionProps> | null>(null)
  const [loadedData, setLoadedData] = useState<ProductReviewsPayload | null>(null)
  const [intent, setIntent] = useState<ProductReviewsSectionProps["initialIntent"]>(null)

  function handleClick(e: MouseEvent<HTMLDivElement>) {
    if (Interactive && loadedData) return
    const trigger = (e.target as HTMLElement | null)?.closest<HTMLElement>(
      "[data-review-tab],[data-review-topic],[data-review-page],[data-review-write],[data-review-helpful],[data-review-filter],[data-review-photos],[data-review-sort]"
    )
    if (!trigger) return
    e.preventDefault()

    const nextIntent: NonNullable<ProductReviewsSectionProps["initialIntent"]> = {}
    const tab = trigger.getAttribute("data-review-tab")
    const topic = trigger.getAttribute("data-review-topic")
    const page = trigger.getAttribute("data-review-page")
    const helpful = trigger.getAttribute("data-review-helpful")
    if (tab === "shop" || tab === "item") nextIntent.tab = tab
    if (topic !== null) {
      nextIntent.topic = topic || null
      nextIntent.page = 1
    } else if (page !== null) {
      nextIntent.page = Math.max(1, Number(page) || 1)
      nextIntent.topic = activeTopic
    }
    if (trigger.getAttribute("data-review-write") === "true") nextIntent.openWrite = true
    if (trigger.getAttribute("data-review-filter") === "true") nextIntent.openFilter = true
    if (trigger.getAttribute("data-review-photos") === "true") nextIntent.photosOnly = true
    if (trigger.getAttribute("data-review-sort") === "true") nextIntent.openSort = true
    if (helpful) nextIntent.helpfulReviewId = helpful

    const sp = new URLSearchParams({ page: String(nextIntent.page ?? 1), limit: "5" })
    const fetchTopic = nextIntent.topic !== undefined ? nextIntent.topic : activeTopic
    if (fetchTopic) sp.set("topic", fetchTopic)

    void Promise.all([
      import("./ProductReviewsSection").then((m) => m.ProductReviewsSection),
      fetch(`/api/products/${encodeURIComponent(productHandle)}/reviews?${sp}`, { cache: "no-store" })
        .then((r) => (r.ok ? (r.json() as Promise<ProductReviewsPayload>) : EMPTY))
        .catch(() => EMPTY),
    ]).then(([Comp, payload]) => {
      setIntent(nextIntent)
      setLoadedData(payload)
      setInteractive(() => Comp)
    })
  }

  if (Interactive && loadedData) {
    return (
      <Interactive
        productHandle={productHandle}
        productTitle={productTitle}
        initialData={loadedData}
        shopReviewCount={shopReviewCount}
        initialIntent={intent}
      />
    )
  }

  return <div onClick={handleClick}>{children}</div>
}
