import { AbstractPaymentProvider, PaymentActions, PaymentSessionStatus } from "@medusajs/framework/utils"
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
import { randomUUID } from "node:crypto"
import { isLocalManualTestAllowed, isProductionEnv } from "../../lib/payment-config"

export interface ManualTestPaymentOptions {
  allowInNonProdOnly?: boolean
}

/**
 * Development-only payment provider (`manual-test`) that authorises instantly
 * without collecting or storing any card data. Disabled in production via
 * payment-config.ts and guarded at construction time.
 */
class ManualTestPaymentProviderService extends AbstractPaymentProvider<ManualTestPaymentOptions> {
  static identifier = "manual-test"

  static validateOptions(_options: Record<string, unknown>): void {
    if (isProductionEnv(process.env) && !isLocalManualTestAllowed(process.env)) {
      throw new Error("manual-test payment provider cannot be enabled in production.")
    }
  }

  constructor(container: Record<string, unknown>, options: ManualTestPaymentOptions = {}) {
    super(container, options)
    if (isProductionEnv(process.env) && !isLocalManualTestAllowed(process.env)) {
      throw new Error("manual-test payment provider cannot be instantiated in production.")
    }
  }

  async initiatePayment(input: InitiatePaymentInput): Promise<InitiatePaymentOutput> {
    const id = `mt_pay_${randomUUID().replace(/-/g, "").slice(0, 16)}`
    return {
      id,
      status: PaymentSessionStatus.PENDING,
      data: {
        id,
        provider: "manual-test",
        amount: input.amount,
        currency_code: input.currency_code,
        status: PaymentSessionStatus.PENDING,
      },
    }
  }

  async authorizePayment(input: AuthorizePaymentInput): Promise<AuthorizePaymentOutput> {
    const existingId =
      typeof input.data?.id === "string"
        ? input.data.id
        : `mt_pay_${randomUUID().replace(/-/g, "").slice(0, 16)}`
    const nowIso = new Date().toISOString()
    // In development/local test, capture on authorisation so placed orders enter the
    // fulfilment pipeline (dry-run supplier request + "In production" tracking stage).
    return {
      status: PaymentSessionStatus.CAPTURED,
      data: {
        ...(input.data || {}),
        id: existingId,
        provider: "manual-test",
        authorized_at: nowIso,
        captured_at: nowIso,
        status: PaymentSessionStatus.CAPTURED,
      },
    }
  }

  async capturePayment(input: CapturePaymentInput): Promise<CapturePaymentOutput> {
    return {
      data: {
        ...(input.data || {}),
        captured_at: new Date().toISOString(),
        status: PaymentSessionStatus.CAPTURED,
      },
    }
  }

  async cancelPayment(input: CancelPaymentInput): Promise<CancelPaymentOutput> {
    return {
      data: {
        ...(input.data || {}),
        canceled_at: new Date().toISOString(),
        status: PaymentSessionStatus.CANCELED,
      },
    }
  }

  async deletePayment(input: DeletePaymentInput): Promise<DeletePaymentOutput> {
    return {
      data: input.data || {},
    }
  }

  async getPaymentStatus(input: GetPaymentStatusInput): Promise<GetPaymentStatusOutput> {
    const rawStatus = input.data?.status
    if (rawStatus === PaymentSessionStatus.CAPTURED) {
      return { status: PaymentSessionStatus.CAPTURED, data: input.data }
    }
    if (rawStatus === PaymentSessionStatus.CANCELED) {
      return { status: PaymentSessionStatus.CANCELED, data: input.data }
    }
    if (rawStatus === PaymentSessionStatus.AUTHORIZED) {
      return { status: PaymentSessionStatus.AUTHORIZED, data: input.data }
    }
    return { status: PaymentSessionStatus.PENDING, data: input.data }
  }

  async refundPayment(input: RefundPaymentInput): Promise<RefundPaymentOutput> {
    return {
      data: {
        ...(input.data || {}),
        refunded_amount: input.amount,
        refunded_at: new Date().toISOString(),
      },
    }
  }

  async retrievePayment(input: RetrievePaymentInput): Promise<RetrievePaymentOutput> {
    return {
      data: input.data || {},
    }
  }

  async updatePayment(input: UpdatePaymentInput): Promise<UpdatePaymentOutput> {
    return {
      status: PaymentSessionStatus.PENDING,
      data: {
        ...(input.data || {}),
        amount: input.amount,
        currency_code: input.currency_code,
      },
    }
  }

  async getWebhookActionAndData(
    _payload: ProviderWebhookPayload["payload"]
  ): Promise<WebhookActionResult> {
    return {
      action: PaymentActions.NOT_SUPPORTED,
    }
  }
}

export default ManualTestPaymentProviderService
