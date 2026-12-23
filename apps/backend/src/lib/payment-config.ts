export interface PaymentProviderConfigEntry {
  resolve: string
  id: string
  options?: Record<string, unknown>
}

export interface EnabledPaymentProviderSummary {
  id: string
  code: "manual-test" | "stripe" | "paypal"
  label: string
  description: string
  test_mode: boolean
}

export const MANUAL_TEST_PROVIDER_ID = "pp_manual-test_dev"
export const STRIPE_PROVIDER_ID = "pp_stripe_stripe"
export const PAYPAL_PROVIDER_ID = "pp_paypal_paypal"

function nonEmpty(val: string | undefined): string {
  return typeof val === "string" ? val.trim() : ""
}

function isLoopbackUrl(raw: string): boolean {
  try {
    return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(raw).hostname)
  } catch {
    return false
  }
}

export function isProductionEnv(env: Record<string, string | undefined> = process.env): boolean {
  return nonEmpty(env.NODE_ENV).toLowerCase() === "production"
}

export function isLocalhostDomain(env: Record<string, string | undefined> = process.env): boolean {
  const domain = nonEmpty(env.DOMAIN).toLowerCase()
  return domain === "localhost" || domain === "127.0.0.1"
}

/**
 * F22: Explicit test-only switch allowing `manual-test` in a local production build
 * ONLY when DOMAIN is strictly `localhost` or `127.0.0.1`. Start-up refuses this switch
 * on any non-localhost DOMAIN.
 */
export function isLocalManualTestAllowed(
  env: Record<string, string | undefined> = process.env
): boolean {
  if (!isProductionEnv(env)) return true
  return nonEmpty(env.ALLOW_LOCAL_MANUAL_TEST_PAYMENT) === "1" && isLocalhostDomain(env)
}

export function isStripeConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return nonEmpty(env.STRIPE_API_KEY).length > 0
}

/**
 * The checkout can only show a card form when it has both halves of the key pair:
 * the secret key creates the payment, the publishable key renders Stripe's fields.
 */
export function isStripeCheckoutReady(
  env: Record<string, string | undefined> = process.env
): boolean {
  return isStripeConfigured(env) && nonEmpty(env.STRIPE_PUBLISHABLE_KEY).startsWith("pk_")
}

export function isStripeWalletsEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  return nonEmpty(env.STRIPE_WALLETS_ENABLED) === "1"
}

export function getStripePublishableKey(
  env: Record<string, string | undefined> = process.env
): string | null {
  return isStripeCheckoutReady(env) ? nonEmpty(env.STRIPE_PUBLISHABLE_KEY) : null
}

/** Providers where the shopper acts with the provider before an order can be created. */
export function isExternalPaymentProvider(providerId: string): boolean {
  return providerId === STRIPE_PROVIDER_ID || providerId === PAYPAL_PROVIDER_ID
}

export function isPayPalConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return nonEmpty(env.PAYPAL_CLIENT_ID).length > 0 && nonEmpty(env.PAYPAL_CLIENT_SECRET).length > 0
}

/**
 * Builds the Medusa Payment Module `providers` array strictly from env.
 * - Stripe is enabled only when STRIPE_API_KEY is set (offered at checkout only together
 *   with STRIPE_PUBLISHABLE_KEY).
 * - PayPal is enabled only when PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET are set.
 * - `manual-test` is enabled ONLY when NODE_ENV !== "production".
 */
export function buildPaymentProvidersConfig(
  env: Record<string, string | undefined> = process.env
): PaymentProviderConfigEntry[] {
  const providers: PaymentProviderConfigEntry[] = []

  if (!isProductionEnv(env) || isLocalManualTestAllowed(env)) {
    providers.push({
      resolve: "./src/modules/payment-manual-test",
      id: "dev",
      options: {
        allowInNonProdOnly: !isLocalManualTestAllowed(env),
      },
    })
  }

  if (isStripeConfigured(env)) {
    const stripeKey = nonEmpty(env.STRIPE_API_KEY)
    const webhookSecret = nonEmpty(env.STRIPE_WEBHOOK_SECRET)
    const rawAutoMethods = nonEmpty(env.STRIPE_AUTOMATIC_PAYMENT_METHODS).toLowerCase()
    const automaticPaymentMethods = rawAutoMethods !== "0" && rawAutoMethods !== "false"
    providers.push({
      resolve: "@medusajs/medusa/payment-stripe",
      id: "stripe",
      options: {
        apiKey: stripeKey,
        ...(webhookSecret ? { webhookSecret } : {}),
        // Authorise at checkout, capture once the order exists (lib/capture-payments.ts).
        // A shopper whose order cannot be created is never charged.
        capture: false,
        automaticPaymentMethods,
      },
    })
  }

  if (isPayPalConfigured(env)) {
    providers.push({
      resolve: "./src/modules/payment-paypal",
      id: "paypal",
      options: {
        clientId: nonEmpty(env.PAYPAL_CLIENT_ID),
        clientSecret: nonEmpty(env.PAYPAL_CLIENT_SECRET),
        sandbox: nonEmpty(env.PAYPAL_SANDBOX).toLowerCase() !== "false",
        ...(nonEmpty(env.PAYPAL_WEBHOOK_ID) ? { webhookId: nonEmpty(env.PAYPAL_WEBHOOK_ID) } : {}),
        storeUrl:
          nonEmpty(env.STOREFRONT_URL) ||
          nonEmpty(env.STORE_URL) ||
          (isProductionEnv(env) ? "" : "http://localhost:58000"),
        brandName: nonEmpty(env.STORE_NAME),
        // Only a local test double may replace PayPal's host, and never in production.
        ...(!isProductionEnv(env) && isLoopbackUrl(nonEmpty(env.PAYPAL_API_BASE_URL))
          ? { apiBaseUrl: nonEmpty(env.PAYPAL_API_BASE_URL) }
          : {}),
      },
    })
  }

  return providers
}

/**
 * Returns the exact Medusa `payment_provider` IDs enabled for the current environment.
 * Medusa builds provider IDs as `pp_${identifier}_${id}`.
 */
export function listEnabledPaymentProviders(
  env: Record<string, string | undefined> = process.env
): EnabledPaymentProviderSummary[] {
  const out: EnabledPaymentProviderSummary[] = []

  if (isStripeCheckoutReady(env)) {
    const key = nonEmpty(env.STRIPE_API_KEY)
    out.push({
      id: STRIPE_PROVIDER_ID,
      code: "stripe",
      label: isStripeWalletsEnabled(env)
        ? "Card, Apple Pay or Google Pay"
        : "Credit or Debit Card",
      description: "Processed by Stripe. Your card details never touch our server.",
      test_mode: /^(sk|rk)_test_/.test(key),
    })
  }

  if (isPayPalConfigured(env)) {
    out.push({
      id: PAYPAL_PROVIDER_ID,
      code: "paypal",
      label: "PayPal",
      description: "You will approve the payment on PayPal, then come back here.",
      test_mode: nonEmpty(env.PAYPAL_SANDBOX).toLowerCase() !== "false",
    })
  }

  if (!isProductionEnv(env) || isLocalManualTestAllowed(env)) {
    out.push({
      id: MANUAL_TEST_PROVIDER_ID,
      code: "manual-test",
      label: "Test payment (manual-test)",
      description: "Development test provider that authorizes immediately without card entry.",
      test_mode: true,
    })
  }

  return out
}

export function listEnabledPaymentProviderIds(
  env: Record<string, string | undefined> = process.env
): string[] {
  return listEnabledPaymentProviders(env).map((p) => p.id)
}
