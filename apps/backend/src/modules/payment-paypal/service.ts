import { errorMessage } from "../../lib/error-message"
import {
  AbstractPaymentProvider,
  MedusaError,
  PaymentActions,
  PaymentSessionStatus,
} from "@medusajs/framework/utils"
import type {
  AuthorizePaymentInput,
  AuthorizePaymentOutput,
  CancelPaymentInput,
  CancelPaymentOutput,
  CapturePaymentInput,
  CapturePaymentOutput,
  DeletePaymentInput,
  DeletePaymentOutput,
  GetPaymentStatusInput,
  GetPaymentStatusOutput,
  InitiatePaymentInput,
  InitiatePaymentOutput,
  ProviderWebhookPayload,
  RefundPaymentInput,
  RefundPaymentOutput,
  RetrievePaymentInput,
  RetrievePaymentOutput,
  UpdatePaymentInput,
  UpdatePaymentOutput,
  WebhookActionResult,
} from "@medusajs/framework/types"

export interface PayPalPaymentOptions {
  clientId: string
  clientSecret: string
  sandbox?: boolean
  webhookId?: string
  /** Storefront origin PayPal sends the shopper back to. */
  storeUrl?: string
  brandName?: string
  /** Test double for the PayPal REST host. Refused in production by payment-config. */
  apiBaseUrl?: string
}

interface PayPalAmount {
  currency_code?: string
  value?: string
}

interface PayPalCapture {
  id?: string
  status?: string
  custom_id?: string
  amount?: PayPalAmount
}

interface PayPalOrder {
  id?: string
  status?: string
  links?: Array<{ rel?: string; href?: string }>
  purchase_units?: Array<{
    custom_id?: string
    amount?: PayPalAmount
    payments?: { captures?: PayPalCapture[] }
  }>
}

const REQUEST_TIMEOUT_MS = 15_000
const PAYPAL_ID_RE = /^[A-Za-z0-9-]{6,64}$/
/** Answers that mean the capture was refused. Anything else may still have taken the money. */
const DEFINITE_REFUSAL = new Set([400, 403, 404, 422])
const ZERO_DECIMAL = new Set(["JPY", "HUF", "TWD"])

/** PayPal amounts are decimal strings; zero-decimal currencies take no fraction. */
export function toPayPalAmount(amount: unknown, currency: string): string {
  const raw =
    amount && typeof amount === "object" && "numeric" in amount
      ? (amount as { numeric: unknown }).numeric
      : amount && typeof amount === "object" && "value" in amount
        ? (amount as { value: unknown }).value
        : amount
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "PayPal needs a positive amount.")
  }
  return n.toFixed(ZERO_DECIMAL.has(currency.toUpperCase()) ? 0 : 2)
}

class PayPalRequestError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly issue: string,
    readonly debugId: string
  ) {
    super(`PayPal request failed: http=${httpStatus} issue=${issue} debug_id=${debugId}`)
  }
}

/**
 * PayPal Orders v2 with `intent: CAPTURE`.
 *
 * The shopper approves on PayPal, which moves no money. The capture happens in
 * `authorizePayment`, which Medusa calls while it completes the cart, so a shopper is
 * charged only when an order is being created. If the rest of the completion fails,
 * Medusa calls `cancelPayment`, which refunds that capture.
 *
 * Every state this class reports comes from PayPal's API, never from a local guess.
 */
class PayPalPaymentProviderService extends AbstractPaymentProvider<PayPalPaymentOptions> {
  static identifier = "paypal"

  static validateOptions(options: Record<string, unknown>): void {
    const clientId = typeof options.clientId === "string" ? options.clientId.trim() : ""
    const clientSecret = typeof options.clientSecret === "string" ? options.clientSecret.trim() : ""
    if (!clientId || !clientSecret) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "PayPal provider requires clientId and clientSecret."
      )
    }
  }

  protected baseUrl_: string
  private token_: { value: string; expiresAt: number } | null = null

  constructor(container: Record<string, unknown>, options: PayPalPaymentOptions) {
    super(container, options)
    this.baseUrl_ =
      options.apiBaseUrl?.trim().replace(/\/+$/, "") ||
      (options.sandbox !== false
        ? "https://api-m.sandbox.paypal.com"
        : "https://api-m.paypal.com")
  }

  private async getAccessToken(): Promise<string> {
    if (this.token_ && this.token_.expiresAt > Date.now()) return this.token_.value
    const auth = Buffer.from(`${this.config.clientId}:${this.config.clientSecret}`).toString("base64")
    const res = await fetch(`${this.baseUrl_}/v1/oauth2/token`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!res.ok) {
      throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "PayPal authentication failed.")
    }
    const json = (await res.json()) as { access_token?: string; expires_in?: number }
    if (!json.access_token) {
      throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "PayPal access token missing.")
    }
    const ttlMs = Math.max(0, Number(json.expires_in || 0) - 60) * 1000
    this.token_ = { value: json.access_token, expiresAt: Date.now() + ttlMs }
    return json.access_token
  }

  private async request<T>(
    method: "GET" | "POST" | "PATCH",
    path: string,
    options: { body?: unknown; requestId?: string } = {}
  ): Promise<T> {
    const token = await this.getAccessToken()
    const res = await fetch(`${this.baseUrl_}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Prefer: "return=representation",
        // PayPal replays the first response for a repeated id, so a retry never charges twice.
        ...(options.requestId ? { "PayPal-Request-Id": options.requestId.slice(0, 108) } : {}),
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    const text = await res.text()
    let json: unknown = {}
    try {
      json = text ? JSON.parse(text) : {}
    } catch {
      json = {}
    }
    if (!res.ok) {
      if (res.status === 401) this.token_ = null
      const err = json as { name?: string; debug_id?: string; details?: Array<{ issue?: string }> }
      throw new PayPalRequestError(
        res.status,
        err.details?.[0]?.issue || err.name || "UNKNOWN",
        err.debug_id || "-"
      )
    }
    return json as T
  }

  private orderIdFrom(data: Record<string, unknown> | undefined): string {
    const id = typeof data?.id === "string" ? data.id.trim() : ""
    if (!PAYPAL_ID_RE.test(id)) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "PayPal order ID is missing.")
    }
    return id
  }

  private fetchOrder(orderId: string): Promise<PayPalOrder> {
    return this.request<PayPalOrder>("GET", `/v2/checkout/orders/${encodeURIComponent(orderId)}`)
  }

  private findCapture(order: PayPalOrder): PayPalCapture | null {
    const captures = (order.purchase_units || []).flatMap((u) => u.payments?.captures || [])
    return (
      captures.find((c) => c.status === "COMPLETED") ||
      captures.find((c) => c.status === "PENDING") ||
      captures[0] ||
      null
    )
  }

  /** Keeps only what later calls need. Payer name, email and address stay at PayPal. */
  private sessionData(
    previous: Record<string, unknown> | undefined,
    order: PayPalOrder
  ): Record<string, unknown> {
    const capture = this.findCapture(order)
    const amount = order.purchase_units?.[0]?.amount
    const approveUrl =
      order.links?.find((l) => l.rel === "payer-action")?.href ||
      order.links?.find((l) => l.rel === "approve")?.href ||
      (typeof previous?.approve_url === "string" ? previous.approve_url : null)
    return {
      ...(previous?.session_id ? { session_id: previous.session_id } : {}),
      id: order.id || previous?.id,
      status: order.status || previous?.status || "CREATED",
      approve_url: approveUrl,
      amount: amount?.value ?? previous?.amount ?? null,
      currency_code: amount?.currency_code ?? previous?.currency_code ?? null,
      capture_id: capture?.id ?? previous?.capture_id ?? null,
      capture_status: capture?.status ?? previous?.capture_status ?? null,
    }
  }

  private statusOf(order: PayPalOrder): PaymentSessionStatus {
    const capture = this.findCapture(order)
    if (capture?.status === "COMPLETED") return PaymentSessionStatus.CAPTURED
    // Money is on its way (eCheck, PayPal review). The capture webhook settles it later.
    if (capture?.status === "PENDING") return PaymentSessionStatus.PENDING_AUTHORIZATION
    if (capture) return PaymentSessionStatus.ERROR
    if (order.status === "VOIDED") return PaymentSessionStatus.CANCELED
    return PaymentSessionStatus.REQUIRES_MORE
  }

  async initiatePayment(input: InitiatePaymentInput): Promise<InitiatePaymentOutput> {
    const currency = String(input.currency_code || "USD").toUpperCase()
    const value = toPayPalAmount(input.amount, currency)
    const sessionId = typeof input.data?.session_id === "string" ? input.data.session_id : ""
    const storeUrl = (this.config.storeUrl || "").trim().replace(/\/+$/, "")
    if (!storeUrl) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "PayPal needs the storefront URL to return the shopper to."
      )
    }
    let order: PayPalOrder
    try {
      order = await this.request<PayPalOrder>("POST", "/v2/checkout/orders", {
        requestId: `create-${input.context?.idempotency_key || sessionId || crypto.randomUUID()}`,
        body: {
          intent: "CAPTURE",
          purchase_units: [
            {
              ...(sessionId ? { custom_id: sessionId } : {}),
              amount: { currency_code: currency, value },
            },
          ],
          payment_source: {
            paypal: {
              experience_context: {
                ...(this.config.brandName ? { brand_name: this.config.brandName.slice(0, 127) } : {}),
                shipping_preference: "NO_SHIPPING",
                user_action: "PAY_NOW",
                return_url: `${storeUrl}/checkout?paypal=approved`,
                cancel_url: `${storeUrl}/checkout?paypal=cancelled`,
              },
            },
          },
        },
      })
    } catch (err) {
      throw this.safeError("Could not create the PayPal order.", err)
    }
    if (!order.id) {
      throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "PayPal returned no order id.")
    }
    return {
      id: order.id,
      status: PaymentSessionStatus.PENDING,
      data: this.sessionData({ ...(input.data || {}), amount: value, currency_code: currency }, order),
    }
  }

  async authorizePayment(input: AuthorizePaymentInput): Promise<AuthorizePaymentOutput> {
    const orderId = this.orderIdFrom(input.data)
    let order: PayPalOrder
    try {
      order = await this.fetchOrder(orderId)
    } catch (err) {
      throw this.safeError("Could not read the PayPal order.", err)
    }

    const expected = typeof input.data?.amount === "string" ? input.data.amount : null
    const actual = order.purchase_units?.[0]?.amount?.value ?? null
    if (expected && actual && Number(expected) !== Number(actual)) {
      return { status: PaymentSessionStatus.ERROR, data: this.sessionData(input.data, order) }
    }

    if (order.status === "APPROVED") {
      try {
        order = await this.request<PayPalOrder>(
          "POST",
          `/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`,
          { requestId: `capture-${orderId}`, body: {} }
        )
      } catch (err) {
        if (err instanceof PayPalRequestError && err.issue === "ORDER_ALREADY_CAPTURED") {
          order = await this.fetchOrder(orderId)
        } else if (
          err instanceof PayPalRequestError &&
          DEFINITE_REFUSAL.has(err.httpStatus)
        ) {
          // Declined or not approvable: no money moved, the shopper picks another source.
          return {
            status: PaymentSessionStatus.REQUIRES_MORE,
            data: { ...this.sessionData(input.data, order), last_issue: err.issue },
          }
        } else {
          // Unknown outcome (timeout, 5xx, 409 still running, 429): ask PayPal instead of guessing.
          try {
            order = await this.fetchOrder(orderId)
          } catch {
            throw this.safeError("Could not confirm the PayPal payment.", err)
          }
          if (!this.findCapture(order)) {
            throw this.safeError("Could not confirm the PayPal payment.", err)
          }
        }
      }
    }

    return { status: this.statusOf(order), data: this.sessionData(input.data, order) }
  }

  /** Orders use `intent: CAPTURE`, so the money was taken in `authorizePayment`. */
  async capturePayment(input: CapturePaymentInput): Promise<CapturePaymentOutput> {
    const orderId = this.orderIdFrom(input.data)
    let order: PayPalOrder
    try {
      order = await this.fetchOrder(orderId)
    } catch (err) {
      throw this.safeError("Could not read the PayPal order.", err)
    }
    if (this.findCapture(order)?.status !== "COMPLETED") {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "PayPal has not completed this payment yet."
      )
    }
    return { data: this.sessionData(input.data, order) }
  }

  /** Medusa calls this when an order could not be finished, or is cancelled before capture. */
  async cancelPayment(input: CancelPaymentInput): Promise<CancelPaymentOutput> {
    const data = input.data || {}
    if (!data.id) return { data }
    let order: PayPalOrder
    try {
      order = await this.fetchOrder(this.orderIdFrom(data))
    } catch (err) {
      throw this.safeError("Could not read the PayPal order.", err)
    }
    const capture = this.findCapture(order)
    if (capture?.id && (capture.status === "COMPLETED" || capture.status === "PENDING")) {
      await this.refundCapture(capture.id, undefined, `cancel-${capture.id}`)
      return { data: { ...this.sessionData(data, order), refunded: true } }
    }
    // An order without a capture holds no money. PayPal lets it expire on its own.
    return { data: this.sessionData(data, order) }
  }

  /**
   * Medusa deletes the session when the cart changes or another payment is chosen. If PayPal
   * already took the money (its answer was lost), that money goes back here, because nothing
   * else will ever point to it.
   */
  async deletePayment(input: DeletePaymentInput): Promise<DeletePaymentOutput> {
    const data = input.data || {}
    if (!data.id) return { data }
    let order: PayPalOrder
    try {
      order = await this.fetchOrder(this.orderIdFrom(data))
    } catch {
      // The checkout refuses to get here while an earlier capture is unclear (paypal-attempt.ts).
      // For a payment nobody approved, a PayPal outage must not block paying another way.
      return { data }
    }
    const capture = this.findCapture(order)
    if (capture?.status === "PENDING") {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "PayPal is still processing this payment, so it cannot be replaced yet."
      )
    }
    if (capture?.id && capture.status === "COMPLETED") {
      await this.refundCapture(capture.id, undefined, `cancel-${capture.id}`)
    }
    return { data: this.sessionData(data, order) }
  }

  async getPaymentStatus(input: GetPaymentStatusInput): Promise<GetPaymentStatusOutput> {
    try {
      const order = await this.fetchOrder(this.orderIdFrom(input.data))
      return { status: this.statusOf(order), data: this.sessionData(input.data, order) }
    } catch (err) {
      throw this.safeError("Could not read the PayPal order.", err)
    }
  }

  async refundPayment(input: RefundPaymentInput): Promise<RefundPaymentOutput> {
    const data = input.data || {}
    let captureId = typeof data.capture_id === "string" ? data.capture_id : ""
    let currency = typeof data.currency_code === "string" ? data.currency_code : "USD"
    if (!captureId) {
      let order: PayPalOrder
      try {
        order = await this.fetchOrder(this.orderIdFrom(data))
      } catch (err) {
        throw this.safeError("Could not read the PayPal order.", err)
      }
      captureId = this.findCapture(order)?.id || ""
      currency = order.purchase_units?.[0]?.amount?.currency_code || currency
    }
    if (!captureId) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "This PayPal payment was never captured, so there is nothing to refund."
      )
    }
    await this.refundCapture(
      captureId,
      { currency_code: currency.toUpperCase(), value: toPayPalAmount(input.amount, currency) },
      `refund-${input.context?.idempotency_key || `${captureId}-${toPayPalAmount(input.amount, currency)}`}`
    )
    return { data: { ...data, capture_id: captureId } }
  }

  private async refundCapture(
    captureId: string,
    amount: PayPalAmount | undefined,
    requestId: string
  ): Promise<void> {
    if (!PAYPAL_ID_RE.test(captureId)) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "PayPal capture ID is invalid.")
    }
    try {
      await this.request(
        "POST",
        `/v2/payments/captures/${encodeURIComponent(captureId)}/refund`,
        { requestId, body: amount ? { amount } : {} }
      )
    } catch (err) {
      if (err instanceof PayPalRequestError && err.issue === "CAPTURE_FULLY_REFUNDED") return
      throw this.safeError("PayPal refused the refund.", err)
    }
  }

  async retrievePayment(input: RetrievePaymentInput): Promise<RetrievePaymentOutput> {
    try {
      const order = await this.fetchOrder(this.orderIdFrom(input.data))
      return { data: this.sessionData(input.data, order) }
    } catch (err) {
      throw this.safeError("Could not read the PayPal order.", err)
    }
  }

  async updatePayment(input: UpdatePaymentInput): Promise<UpdatePaymentOutput> {
    const orderId = this.orderIdFrom(input.data)
    const currency = String(input.currency_code || "USD").toUpperCase()
    const value = toPayPalAmount(input.amount, currency)
    if (input.data?.amount === value) {
      return { status: PaymentSessionStatus.PENDING, data: input.data }
    }
    try {
      await this.request("PATCH", `/v2/checkout/orders/${encodeURIComponent(orderId)}`, {
        body: [
          {
            op: "replace",
            path: "/purchase_units/@reference_id=='default'/amount",
            value: { currency_code: currency, value },
          },
        ],
      })
    } catch (err) {
      throw this.safeError("Could not update the PayPal order.", err)
    }
    return {
      status: PaymentSessionStatus.PENDING,
      data: { ...(input.data || {}), amount: value, currency_code: currency },
    }
  }

  /**
   * Medusa also exposes `/hooks/payment/:provider`, which does not check PayPal's signature.
   * So the payload is only a hint: the capture is read back from PayPal, and the session id,
   * status and amount come from that answer. A forged event can never mark an order paid.
   */
  async getWebhookActionAndData(
    payload: ProviderWebhookPayload["payload"]
  ): Promise<WebhookActionResult> {
    const event = (payload.data || {}) as { event_type?: string; resource?: { id?: string } }
    const eventType = String(event.event_type || "")
    const captureId = typeof event.resource?.id === "string" ? event.resource.id : ""
    if (
      !["PAYMENT.CAPTURE.COMPLETED", "PAYMENT.CAPTURE.DENIED"].includes(eventType) ||
      !PAYPAL_ID_RE.test(captureId)
    ) {
      return { action: PaymentActions.NOT_SUPPORTED }
    }
    let capture: PayPalCapture
    try {
      capture = await this.request<PayPalCapture>(
        "GET",
        `/v2/payments/captures/${encodeURIComponent(captureId)}`
      )
    } catch (err) {
      if (err instanceof PayPalRequestError && err.httpStatus === 404) {
        return { action: PaymentActions.NOT_SUPPORTED }
      }
      throw this.safeError("Could not read the PayPal capture.", err)
    }
    const sessionId = capture.custom_id || ""
    if (!sessionId) return { action: PaymentActions.NOT_SUPPORTED }
    const data = { session_id: sessionId, amount: Number(capture.amount?.value || 0) }
    if (capture.status === "COMPLETED") return { action: PaymentActions.SUCCESSFUL, data }
    if (capture.status === "DECLINED" || capture.status === "FAILED") {
      return { action: PaymentActions.FAILED, data }
    }
    return { action: PaymentActions.NOT_SUPPORTED }
  }

  private safeError(message: string, err: unknown): MedusaError {
    if (err instanceof MedusaError) return err
    const detail = errorMessage(err)
    return new MedusaError(MedusaError.Types.UNEXPECTED_STATE, `${message} ${detail}`)
  }
}

export default PayPalPaymentProviderService
