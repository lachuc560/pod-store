import { describe, expect, it } from "vitest"
import {
  AnalyticsDispatcher,
  defaultAnalyticsDispatcher,
  type AnalyticsForwarder,
  type ForwardedAnalyticsEvent,
} from "../forwarder"
import {
  hashSessionId,
  isBotUserAgent,
  validateAnalyticsEventInput,
} from "../validation"

describe("analytics validation, bot filtering, and forwarder interface", () => {
  it("detects common bots and crawlers while allowing normal browsers", () => {
    expect(isBotUserAgent("Googlebot/2.1 (+http://www.google.com/bot.html)")).toBe(true)
    expect(isBotUserAgent("Mozilla/5.0 Chrome-Lighthouse")).toBe(true)
    expect(isBotUserAgent("curl/8.4.0")).toBe(true)
    expect(
      isBotUserAgent(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
      )
    ).toBe(false)
  })

  it("hashes sessions deterministically without exposing the raw session id", () => {
    const raw = "sess_9876543210abcdef"
    const h1 = hashSessionId(raw)
    const h2 = hashSessionId(raw)
    expect(h1).toBe(h2)
    expect(h1).not.toContain(raw)
    expect(h1).toHaveLength(64)
  })

  it("validates allowed first-party analytics events and rejects unknown names", () => {
    const valid = validateAnalyticsEventInput({
      event_name: "add_to_cart",
      product_id: "prod_123",
      product_handle: "wildflower-mug",
      path: "/wildflower-mug-pprod_123",
      metadata: { quantity: 2, currency: "USD" },
    })
    expect(valid.ok).toBe(true)

    const missingProduct = validateAnalyticsEventInput({
      event_name: "add_to_cart",
      path: "/shop/mug",
    })
    expect(missingProduct.ok).toBe(false)

    const unknown = validateAnalyticsEventInput({
      event_name: "custom_third_party_pixel",
    })
    expect(unknown.ok).toBe(false)
  })

  it("has zero enabled forwarder destinations by default and supports pluggable forwarders", async () => {
    expect(defaultAnalyticsDispatcher.listEnabledDestinations()).toEqual([])

    const received: ForwardedAnalyticsEvent[] = []
    const stubForwarder: AnalyticsForwarder = {
      name: "test-sink",
      enabled: true,
      async forward(evt) {
        received.push(evt)
      },
    }
    const dispatcher = new AnalyticsDispatcher([stubForwarder])
    expect(dispatcher.listEnabledDestinations()).toEqual(["test-sink"])

    const res = await dispatcher.dispatch({
      id: "sfevt_1",
      event_name: "page_view",
      product_id: null,
      product_handle: null,
      session_hash: hashSessionId("sess_abc12345"),
      path: "/",
      metadata: null,
      occurred_at: new Date().toISOString(),
    })
    expect(res.forwarded).toBe(1)
    expect(received).toHaveLength(1)
  })
})
