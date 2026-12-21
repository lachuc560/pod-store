const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export async function submitNewsletterEmail(
  rawEmail: string
): Promise<{ ok: true; message: string } | { ok: false; message: string }> {
  const clean = rawEmail.trim()
  if (!EMAIL_RE.test(clean)) {
    return { ok: false, message: "Please enter a valid email address." }
  }
  try {
    const res = await fetch("/api/newsletter", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: clean, source: "storefront-footer" }),
    })
    const payload = (await res.json().catch(() => ({}))) as {
      ok?: boolean
      message?: string
      error?: string
    }
    if (!res.ok || !payload.ok) {
      return {
        ok: false,
        message: payload.error || "Could not subscribe right now. Please try again.",
      }
    }
    return { ok: true, message: payload.message || "You are subscribed." }
  } catch {
    return { ok: false, message: "Could not reach the store service. Please try again." }
  }
}
