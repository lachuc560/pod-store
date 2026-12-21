import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { MedusaService } from "@medusajs/framework/utils"
import { isDemoDataEnabled } from "../../lib/demo-data"
import {
  AnalyticsDispatcher,
  defaultAnalyticsDispatcher,
  type ForwardedAnalyticsEvent,
} from "./forwarder"
import ProductOrderCounter from "./models/product-order-counter"
import StorefrontEvent from "./models/storefront-event"
import {
  hashSessionId,
  isBotUserAgent,
  type NormalizedAnalyticsEventInput,
} from "./validation"

const PAGE_SIZE = 500

export interface CounterConfig {
  inCartsMinThreshold: number
  windowHours: number
}

function loadSiteCounterConfig(): CounterConfig {
  const candidates = [
    resolve(process.cwd(), "../../data/site.json"),
    resolve(process.cwd(), "data/site.json"),
    resolve(__dirname, "../../../../../../data/site.json"),
  ]
  for (const p of candidates) {
    if (!existsSync(p)) continue
    try {
      const parsed = JSON.parse(readFileSync(p, "utf8")) as {
        counters?: { inCartsMinThreshold?: unknown; windowHours?: unknown }
      }
      const threshold = Number(parsed?.counters?.inCartsMinThreshold)
      const windowHours = Number(parsed?.counters?.windowHours)
      return {
        inCartsMinThreshold: Number.isFinite(threshold) && threshold >= 1 ? Math.floor(threshold) : 3,
        windowHours: Number.isFinite(windowHours) && windowHours >= 1 ? Math.floor(windowHours) : 24,
      }
    } catch {
      break
    }
  }
  return { inCartsMinThreshold: 3, windowHours: 24 }
}

class AnalyticsModuleService extends MedusaService({
  StorefrontEvent,
  ProductOrderCounter,
}) {
  private dispatcher: AnalyticsDispatcher = defaultAnalyticsDispatcher

  getCounterConfig(): CounterConfig {
    return loadSiteCounterConfig()
  }

  getEnabledForwarders(): string[] {
    return this.dispatcher.listEnabledDestinations()
  }

  async recordStorefrontEvent(input: {
    event: NormalizedAnalyticsEventInput
    sessionId: string
    userAgent?: string | null
    occurredAt?: Date
    ignoreBotCheck?: boolean
  }): Promise<{ recorded: boolean; is_bot: boolean; event_id: string | null }> {
    const isBot = input.ignoreBotCheck ? false : isBotUserAgent(input.userAgent)
    if (isBot) {
      return { recorded: false, is_bot: true, event_id: null }
    }

    const sessionHash = hashSessionId(input.sessionId)
    const occurredAt = input.occurredAt ?? new Date()

    const created = await this.createStorefrontEvents({
      event_name: input.event.event_name,
      product_id: input.event.product_id,
      product_handle: input.event.product_handle,
      session_hash: sessionHash,
      path: input.event.path,
      metadata: input.event.metadata,
      is_bot: false,
      is_demo: false,
      occurred_at: occurredAt,
    })

    const forwardedPayload: ForwardedAnalyticsEvent = {
      id: created.id,
      event_name: input.event.event_name,
      product_id: input.event.product_id,
      product_handle: input.event.product_handle,
      session_hash: sessionHash,
      path: input.event.path,
      metadata: input.event.metadata,
      occurred_at: occurredAt.toISOString(),
    }

    await this.dispatcher.dispatch(forwardedPayload)

    return { recorded: true, is_bot: false, event_id: created.id }
  }

  async countDistinctRecentSessions(input: {
    event_name: "add_to_cart" | "view_item"
    product_id?: string | null
    product_handle?: string | null
    windowHours?: number
    nowMs?: number
    includeDemo?: boolean
  }): Promise<number> {
    if (!input.product_id && !input.product_handle) return 0
    const includeDemo = input.includeDemo ?? isDemoDataEnabled()
    const cfg = loadSiteCounterConfig()
    const windowHours = input.windowHours ?? cfg.windowHours
    const nowMs = input.nowMs ?? Date.now()
    const cutoff = new Date(nowMs - windowHours * 60 * 60 * 1000)

    const sessions = new Set<string>()
    let skip = 0
    while (true) {
      const where: Record<string, unknown> = {
        event_name: input.event_name,
        is_bot: false,
        occurred_at: { $gte: cutoff },
      }
      if (!includeDemo) {
        where.is_demo = false
      }
      if (input.product_id) {
        where.product_id = input.product_id
      } else if (input.product_handle) {
        where.product_handle = input.product_handle
      }

      const batch = await this.listStorefrontEvents(where, {
        skip,
        take: PAGE_SIZE,
      })

      for (const row of batch) {
        if (!includeDemo && Boolean(row.is_demo)) continue
        if (row.session_hash && !row.is_bot) {
          sessions.add(row.session_hash)
        }
      }

      if (batch.length < PAGE_SIZE) break
      skip += PAGE_SIZE
    }

    return sessions.size
  }

  async countDistinctAddToCartSessionsByProduct(
    windowHours = 24 * 7,
    nowMs = Date.now(),
    options?: { includeDemo?: boolean }
  ): Promise<Map<string, number>> {
    const includeDemo = options?.includeDemo ?? isDemoDataEnabled()
    const cutoff = new Date(nowMs - windowHours * 60 * 60 * 1000)
    const sessionsByProduct = new Map<string, Set<string>>()
    let skip = 0
    while (true) {
      const where: Record<string, unknown> = {
        event_name: "add_to_cart",
        is_bot: false,
        occurred_at: { $gte: cutoff },
      }
      if (!includeDemo) {
        where.is_demo = false
      }
      const batch = await this.listStorefrontEvents(where, {
        skip,
        take: PAGE_SIZE,
      })

      for (const row of batch) {
        if (!includeDemo && Boolean(row.is_demo)) continue
        if (!row.product_id || !row.session_hash || row.is_bot) continue
        let set = sessionsByProduct.get(row.product_id)
        if (!set) {
          set = new Set<string>()
          sessionsByProduct.set(row.product_id, set)
        }
        set.add(row.session_hash)
      }

      if (batch.length < PAGE_SIZE) break
      skip += PAGE_SIZE
    }

    const counts = new Map<string, number>()
    for (const [productId, set] of sessionsByProduct.entries()) {
      counts.set(productId, set.size)
    }
    return counts
  }

  async countDistinctViewSessionsByProduct(
    windowHours = 24 * 30,
    nowMs = Date.now(),
    options?: { includeDemo?: boolean }
  ): Promise<Map<string, number>> {
    const includeDemo = options?.includeDemo ?? isDemoDataEnabled()
    const cutoff = new Date(nowMs - windowHours * 60 * 60 * 1000)
    const sessionsByProduct = new Map<string, Set<string>>()
    let skip = 0
    while (true) {
      const where: Record<string, unknown> = {
        event_name: "view_item",
        is_bot: false,
        occurred_at: { $gte: cutoff },
      }
      if (!includeDemo) {
        where.is_demo = false
      }
      const batch = await this.listStorefrontEvents(where, {
        skip,
        take: PAGE_SIZE,
      })

      for (const row of batch) {
        if (!includeDemo && Boolean(row.is_demo)) continue
        if (!row.product_id || !row.session_hash || row.is_bot) continue
        let set = sessionsByProduct.get(row.product_id)
        if (!set) {
          set = new Set<string>()
          sessionsByProduct.set(row.product_id, set)
        }
        set.add(row.session_hash)
      }

      if (batch.length < PAGE_SIZE) break
      skip += PAGE_SIZE
    }

    const counts = new Map<string, number>()
    for (const [productId, set] of sessionsByProduct.entries()) {
      counts.set(productId, set.size)
    }
    return counts
  }

  async getOrderCounterIncrements30dByProduct(options?: {
    includeDemo?: boolean
    nowMs?: number
  }): Promise<Map<string, number>> {
    const includeDemo = options?.includeDemo ?? isDemoDataEnabled()
    const nowMs = options?.nowMs ?? Date.now()
    const cutoff = new Date(nowMs - 30 * 24 * 60 * 60 * 1000)
    const counts = new Map<string, number>()
    let skip = 0
    while (true) {
      const where: Record<string, unknown> = {
        recorded_at: { $gte: cutoff },
      }
      if (!includeDemo) {
        where.is_demo = false
      }
      const batch = await this.listProductOrderCounters(where, {
        skip,
        take: PAGE_SIZE,
      })
      for (const row of batch) {
        if (!includeDemo && Boolean(row.is_demo)) continue
        const pid = typeof row.product_id === "string" ? row.product_id.trim() : ""
        const qty = Number(row.orders_30d)
        if (!pid || !Number.isFinite(qty) || qty <= 0) continue
        counts.set(pid, (counts.get(pid) ?? 0) + Math.floor(qty))
      }
      if (batch.length < PAGE_SIZE) break
      skip += PAGE_SIZE
    }
    return counts
  }

  async getProductCartCounter(input: {
    product_id?: string | null
    product_handle?: string | null
    nowMs?: number
    includeDemo?: boolean
  }): Promise<{ in_carts_24h: number; threshold: number; visible: boolean }> {
    const cfg = loadSiteCounterConfig()
    const count = await this.countDistinctRecentSessions({
      event_name: "add_to_cart",
      product_id: input.product_id,
      product_handle: input.product_handle,
      windowHours: cfg.windowHours,
      nowMs: input.nowMs,
      includeDemo: input.includeDemo,
    })
    return {
      in_carts_24h: count,
      threshold: cfg.inCartsMinThreshold,
      visible: count >= cfg.inCartsMinThreshold,
    }
  }
}

export default AnalyticsModuleService
