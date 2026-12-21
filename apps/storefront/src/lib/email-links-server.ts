import { buildBackendCheckoutHeaders } from "./checkout-server"
import { getBackendUrl } from "./search"

export type EmailPreferenceResult = "ok" | "invalid" | "expired" | "error"

/**
 * Passes a signed unsubscribe token to the backend. Pass the caller's signed BFF headers.
 * "check" only says whether the link is usable; it changes nothing.
 */
export async function sendEmailPreference(
  input: {
    token: string
    action: "check" | "unsubscribe" | "resubscribe"
    source?: "link" | "one-click"
  },
  bffHeaders: Record<string, string>
): Promise<EmailPreferenceResult> {
  try {
    const res = await fetch(`${getBackendUrl()}/store/pod/email-preferences`, {
      method: "POST",
      headers: buildBackendCheckoutHeaders(bffHeaders),
      body: JSON.stringify({ source: "link", ...input }),
      cache: "no-store",
    })
    if (res.ok) return "ok"
    const json = (await res.json().catch(() => ({}))) as { reason?: string }
    return json.reason === "invalid" || json.reason === "expired" ? json.reason : "error"
  } catch {
    return "error"
  }
}

export interface RecoverySkippedLine {
  title: string
  reason: "photo" | "unavailable"
}

export type CartRecoveryResult =
  | { status: "invalid" | "expired" | "unavailable" | "current" | "ready" | "error" }
  | {
      status: "restored"
      cart_id: string
      checkout_secret: string
      skipped: RecoverySkippedLine[]
    }

export async function requestCartRecovery(
  input: { token: string; mode: "check" | "restore"; currentCartId: string | null },
  bffHeaders: Record<string, string>
): Promise<CartRecoveryResult> {
  try {
    const res = await fetch(`${getBackendUrl()}/store/pod/cart-recovery`, {
      method: "POST",
      headers: buildBackendCheckoutHeaders(bffHeaders),
      body: JSON.stringify({
        token: input.token,
        mode: input.mode,
        ...(input.currentCartId ? { current_cart_id: input.currentCartId } : {}),
      }),
      cache: "no-store",
    })
    const json = (await res.json().catch(() => ({}))) as CartRecoveryResult
    return json.status ? json : { status: "error" }
  } catch {
    return { status: "error" }
  }
}
