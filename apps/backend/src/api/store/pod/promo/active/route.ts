import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { resolveRepoDataDir } from "../../../../../lib/catalog-data"
import { isProductionEnv } from "../../../../../lib/payment-config"

export interface SitePromoConfig {
  code: string
  text: string
  start: string
  end: string
  placeholder?: boolean
}

export interface MedusaPromotionRecord {
  code?: string | null
  status?: string | null
  deleted_at?: string | Date | null
  is_automatic?: boolean | null
  application_method?: {
    value?: number | string | null
    currency_code?: string | null
    target_type?: string | null
  } | null
  campaign?: {
    starts_at?: string | Date | null
    ends_at?: string | Date | null
    deleted_at?: string | Date | null
    budget?: {
      limit?: number | null
      used?: number | null
    } | null
  } | null
  rules?: Array<{
    attribute?: string | null
    operator?: string | null
    values?: Array<{ value?: string | null } | string> | null
  }> | null
}

const PLAIN_CART_ALLOWED_RULE_ATTRIBUTES = new Set([
  "currency_code",
  "region_id",
  "sales_channel_id",
])

export function loadSitePromoConfig(dataDir = resolveRepoDataDir()): SitePromoConfig | null {
  const sitePath = join(dataDir, "site.json")
  if (!existsSync(sitePath)) return null
  try {
    const parsed = JSON.parse(readFileSync(sitePath, "utf8")) as {
      promo?: Partial<SitePromoConfig> | null
    }
    const p = parsed?.promo
    if (
      !p ||
      typeof p.code !== "string" ||
      !p.code.trim() ||
      typeof p.text !== "string" ||
      !p.text.trim()
    ) {
      return null
    }
    return {
      code: p.code.trim(),
      text: p.text.trim(),
      start: typeof p.start === "string" ? p.start.trim() : "",
      end: typeof p.end === "string" ? p.end.trim() : "",
      placeholder: p.placeholder === true,
    }
  } catch {
    return null
  }
}

export function isPromoWithinWindow(
  promo: Pick<SitePromoConfig, "start" | "end">,
  now = new Date()
): boolean {
  const nowMs = now.getTime()
  if (promo.start) {
    const startMs = Date.parse(promo.start)
    if (!Number.isFinite(startMs) || nowMs < startMs) return false
  }
  if (promo.end) {
    const endMs = Date.parse(promo.end)
    if (!Number.isFinite(endMs) || nowMs > endMs) return false
  }
  return true
}

/**
 * Fail-closed check proving that the advertised Medusa promotion would actually
 * be accepted at checkout for a plain US cart today:
 * - Requires exact `status === "active"` (missing or unknown status returns false!)
 * - Rejects deleted promotions or automatic-only promotions
 * - Checks campaign start/end dates and budget remaining
 * - Rejects customer-restricted or non-plain-cart rules
 * - Checks application_method has a positive value (when present)
 */
export function isMedusaPromotionActive(
  promoRecord: MedusaPromotionRecord | null | undefined,
  expectedCode: string,
  now = new Date()
): boolean {
  if (!promoRecord || promoRecord.deleted_at) return false

  const code = typeof promoRecord.code === "string" ? promoRecord.code.trim() : ""
  if (!code || code.toUpperCase() !== expectedCode.trim().toUpperCase()) return false

  // Fail closed on missing or unknown status (Item 23 / Finding 30)
  if (typeof promoRecord.status !== "string" || promoRecord.status.trim().toLowerCase() !== "active") {
    return false
  }

  if (promoRecord.is_automatic === true) return false

  // Check associated campaign window and budget
  const campaign = promoRecord.campaign
  if (campaign) {
    if (campaign.deleted_at) return false
    const nowMs = now.getTime()
    if (campaign.starts_at) {
      const startMs = Date.parse(String(campaign.starts_at))
      if (!Number.isFinite(startMs) || nowMs < startMs) return false
    }
    if (campaign.ends_at) {
      const endMs = Date.parse(String(campaign.ends_at))
      if (!Number.isFinite(endMs) || nowMs > endMs) return false
    }
    const budget = campaign.budget
    if (budget && budget.limit !== null && budget.limit !== undefined) {
      const limit = Number(budget.limit)
      const used = Number(budget.used ?? 0)
      if (!Number.isFinite(limit) || limit <= 0 || used >= limit) return false
    }
  }

  // Check application method has a positive discount value when present
  if (promoRecord.application_method) {
    const val = Number(promoRecord.application_method.value)
    if (!Number.isFinite(val) || val <= 0) return false
  }

  // Reject restrictive rules that would reject a plain guest cart (e.g. customer_id, customer_group, email)
  if (Array.isArray(promoRecord.rules) && promoRecord.rules.length > 0) {
    for (const rule of promoRecord.rules) {
      const attr = typeof rule?.attribute === "string" ? rule.attribute.trim().toLowerCase() : ""
      if (!attr || !PLAIN_CART_ALLOWED_RULE_ATTRIBUTES.has(attr)) {
        return false
      }
      if (attr === "currency_code") {
        const vals = Array.isArray(rule.values)
          ? rule.values
              .map((v) => (typeof v === "string" ? v : v?.value || ""))
              .map((s) => s.trim().toLowerCase())
          : []
        if (vals.length > 0 && !vals.includes("usd")) {
          return false
        }
      }
    }
  }

  return true
}

export function isPromoBannerAllowedForEnv(
  promo: SitePromoConfig | null,
  env: Record<string, string | undefined> = process.env,
  now = new Date()
): boolean {
  if (!promo) return false
  // A placeholder promo NEVER shows in production (Item 23)
  if (promo.placeholder === true && isProductionEnv(env)) {
    return false
  }
  return isPromoWithinWindow(promo, now)
}

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const promo = loadSitePromoConfig()
  const now = new Date()
  if (!promo || !isPromoBannerAllowedForEnv(promo, process.env, now)) {
    res.setHeader("Cache-Control", "public, max-age=60")
    res.status(200).json({ active: false, promo: null })
    return
  }

  try {
    const promotionService = req.scope.resolve(Modules.PROMOTION) as {
      listPromotions: (
        filters: Record<string, unknown>,
        config?: { take?: number; relations?: string[] }
      ) => Promise<MedusaPromotionRecord[]>
    }
    const matches = await promotionService.listPromotions(
      { code: promo.code },
      { take: 5, relations: ["campaign", "campaign.budget", "rules", "application_method"] }
    )
    const activeMatch = (matches || []).find((m) => isMedusaPromotionActive(m, promo.code, now))
    if (!activeMatch) {
      res.setHeader("Cache-Control", "public, max-age=60")
      res.status(200).json({ active: false, promo: null })
      return
    }

    res.setHeader("Cache-Control", "public, max-age=60")
    res.status(200).json({
      active: true,
      promo: {
        code: promo.code,
        text: promo.text,
        start: promo.start,
        end: promo.end,
        placeholder: promo.placeholder === true,
      },
    })
  } catch {
    res.status(200).json({ active: false, promo: null })
  }
}
