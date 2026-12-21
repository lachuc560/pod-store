import { errorMessage } from "../../lib/error-message"
import type { AnalyticsEventName } from "./validation"

export interface ForwardedAnalyticsEvent {
  id: string
  event_name: AnalyticsEventName
  product_id: string | null
  product_handle: string | null
  session_hash: string
  path: string | null
  metadata: Record<string, string | number | boolean> | null
  occurred_at: string
}

/**
 * Server-side analytics destination interface.
 * No third-party destinations are enabled by default.
 */
export interface AnalyticsForwarder {
  readonly name: string
  readonly enabled: boolean
  forward(event: ForwardedAnalyticsEvent): Promise<void>
}

export class AnalyticsDispatcher {
  private readonly forwarders: AnalyticsForwarder[]

  constructor(forwarders: AnalyticsForwarder[] = []) {
    this.forwarders = [...forwarders]
  }

  listEnabledDestinations(): string[] {
    return this.forwarders.filter((f) => f.enabled).map((f) => f.name)
  }

  async dispatch(event: ForwardedAnalyticsEvent): Promise<{ forwarded: number; errors: string[] }> {
    const active = this.forwarders.filter((f) => f.enabled)
    if (active.length === 0) {
      return { forwarded: 0, errors: [] }
    }

    let forwarded = 0
    const errors: string[] = []
    for (const fwd of active) {
      try {
        await fwd.forward(event)
        forwarded += 1
      } catch (err) {
        errors.push(`${fwd.name}: ${errorMessage(err)}`)
      }
    }
    return { forwarded, errors }
  }
}

// Default server-side dispatcher has zero destinations enabled.
export const defaultAnalyticsDispatcher = new AnalyticsDispatcher([])
