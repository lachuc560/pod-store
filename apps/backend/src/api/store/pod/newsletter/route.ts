import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { recordMarketingConsent } from "../../../../lib/newsletter"

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const DEFAULT_SOURCE = "storefront-footer"
const UNIFORM_SUCCESS_MESSAGE =
  "Thanks for signing up. If you unsubscribed before, check your inbox to confirm."

export function normalizeNewsletterEmail(input: unknown): string | null {
  if (typeof input !== "string") return null
  const normalized = input.trim().toLowerCase()
  if (!normalized || normalized.length > 254) return null
  if (!EMAIL_RE.test(normalized)) return null
  return normalized
}

export function normalizeNewsletterSource(input: unknown): string {
  if (typeof input !== "string") return DEFAULT_SOURCE
  const clean = input.trim().slice(0, 64)
  if (!clean || !/^[a-zA-Z0-9._-]+$/.test(clean)) return DEFAULT_SOURCE
  return clean
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = (req.body || {}) as { email?: unknown; source?: unknown }
  const email = normalizeNewsletterEmail(body.email)

  if (!email) {
    res.status(400).json({
      ok: false,
      error: "Please enter a valid email address.",
    })
    return
  }

  const source = normalizeNewsletterSource(body.source)

  try {
    await recordMarketingConsent(req.scope, { email, source })

    // Identical status and payload whether new or already subscribed (never reveals existence)
    res.status(200).json({
      ok: true,
      message: UNIFORM_SUCCESS_MESSAGE,
    })
  } catch {
    res.status(500).json({
      ok: false,
      error: "Could not save your subscription right now. Please try again.",
    })
  }
}
