import { defineConfig, loadEnv } from "@medusajs/framework/utils"
import { buildFileProvidersConfig } from "./src/lib/file-storage-config"
import { buildPaymentProvidersConfig } from "./src/lib/payment-config"
import { assertProductionStartupConfig, isBuildPhase } from "./src/lib/startup-config"

loadEnv(process.env.NODE_ENV || "development", process.cwd())

function requireEnv(name: string): string {
  const val = process.env[name]?.trim()
  if (!val) {
    throw new Error(`Missing required environment variable: ${name}`)
  }
  return val
}

function resolveWorkerMode(): "shared" | "worker" | "server" {
  const raw = (process.env.MEDUSA_WORKER_MODE || "shared").trim().toLowerCase()
  if (raw === "worker" || raw === "server" || raw === "shared") {
    return raw
  }
  throw new Error(
    `Invalid MEDUSA_WORKER_MODE="${raw}". Expected "shared", "server", or "worker".`
  )
}

const building = isBuildPhase()
if (!building) {
  assertProductionStartupConfig(process.env)
}

const workerMode = resolveWorkerMode()
const disableAdmin =
  process.env.MEDUSA_DISABLE_ADMIN === "true" || workerMode === "worker"
const redisUrl = process.env.REDIS_URL || "redis://127.0.0.1:56379"
const paymentProviders = buildPaymentProvidersConfig(process.env)
const fileProviders = buildFileProvidersConfig(process.env)

export default defineConfig({
  projectConfig: {
    databaseUrl: process.env.DATABASE_URL,
    redisUrl,
    workerMode,
    http: {
      storeCors: process.env.STORE_CORS || "http://localhost:58000",
      adminCors: process.env.ADMIN_CORS || "http://localhost:59000,http://localhost:58000",
      authCors: process.env.AUTH_CORS || "http://localhost:59000,http://localhost:58000",
      jwtSecret: building
        ? process.env.JWT_SECRET || "build_only_placeholder_not_used_at_runtime"
        : requireEnv("JWT_SECRET"),
      jwtExpiresIn: process.env.JWT_EXPIRES_IN?.trim() || "1d",
      cookieSecret: building
        ? process.env.COOKIE_SECRET || "build_only_placeholder_not_used_at_runtime"
        : requireEnv("COOKIE_SECRET"),
    },
  },
  admin: {
    path: "/app",
    disable: disableAdmin,
  },
  modules: [
    {
      resolve: "@medusajs/medusa/cache-redis",
      options: {
        redisUrl,
      },
    },
    {
      resolve: "@medusajs/medusa/event-bus-redis",
      options: {
        redisUrl,
      },
    },
    {
      // Server and worker are separate processes in production. Medusa's default lock lives in
      // one process's memory, so a webhook and the shopper could both turn one cart into an order.
      resolve: "@medusajs/medusa/locking",
      options: {
        providers: [
          {
            resolve: "@medusajs/medusa/locking-redis",
            id: "locking-redis",
            is_default: true,
            options: { redisUrl },
          },
        ],
      },
    },
    {
      resolve: "@medusajs/medusa/workflow-engine-redis",
      options: {
        redis: {
          redisUrl,
        },
      },
    },
    {
      resolve: "@medusajs/medusa/file",
      options: {
        providers: fileProviders,
      },
    },
    {
      resolve: "@medusajs/medusa/payment",
      options: {
        providers: paymentProviders,
      },
    },
    {
      // Manual stays the default provider. pod-standard prices "Standard US Shipping"
      // from lib/cart-quote.ts quoteStandardShipping (free-shipping threshold included).
      resolve: "@medusajs/medusa/fulfillment",
      options: {
        providers: [
          { resolve: "@medusajs/medusa/fulfillment-manual", id: "manual" },
          { resolve: "./src/modules/pod-shipping", id: "pod" },
        ],
      },
    },
    {
      resolve: "@medusajs/medusa/notification",
      options: {
        providers: [
          {
            resolve: "./src/modules/notification-mail",
            id: "pod-mail",
            options: {
              channels: ["email"],
            },
          },
        ],
      },
    },
    {
      resolve: "./src/modules/pod",
    },
    {
      resolve: "./src/modules/fulfil",
    },
    {
      resolve: "./src/modules/reviews",
    },
    {
      resolve: "./src/modules/analytics",
    },
    {
      resolve: "./src/modules/support",
    },
  ],
})
