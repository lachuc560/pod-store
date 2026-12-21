import type { PersonaliserData } from "@pod-store/personalizer"

export function readStoredReorderPayload(
  reorderKey: string
): { data?: PersonaliserData; options?: Record<string, string> } | null {
  if (!/^[a-z0-9_-]{4,64}$/i.test(reorderKey)) return null
  try {
    const raw = window.sessionStorage.getItem(`pod_reorder_${reorderKey}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as {
      data?: PersonaliserData
      options?: Record<string, string>
    }
    return parsed && typeof parsed === "object" ? parsed : null
  } catch {
    return null
  }
}
