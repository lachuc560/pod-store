import { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  createApiKeysWorkflow,
  createRegionsWorkflow,
  createSalesChannelsWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
  updateStoresWorkflow,
} from "@medusajs/medusa/core-flows"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { listEnabledPaymentProviderIds } from "../lib/payment-config"
import { ensureCheckoutSeeded } from "./seed-checkout"

const SALES_CHANNEL_NAME = "Default Sales Channel"
const REGION_NAME = "United States"
const API_KEY_TITLE = "Storefront Publishable Key"

export default async function seedBase({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const storeService = container.resolve(Modules.STORE)
  const salesChannelService = container.resolve(Modules.SALES_CHANNEL)
  const regionService = container.resolve(Modules.REGION)
  const apiKeyService = container.resolve(Modules.API_KEY)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  const storeName = process.env.STORE_NAME || "POD Store"
  const backendPort = process.env.PORT || "59000"
  const backendUrl = `http://localhost:${backendPort}`

  // 1. Sales channel (idempotent)
  const existingChannels = await salesChannelService.listSalesChannels({
    name: SALES_CHANNEL_NAME,
  })
  let salesChannel = existingChannels[0]
  if (!salesChannel) {
    const { result } = await createSalesChannelsWorkflow(container).run({
      input: {
        salesChannelsData: [
          {
            name: SALES_CHANNEL_NAME,
            description: "Primary US storefront sales channel",
          },
        ],
      },
    })
    salesChannel = result[0]
    logger.info(`Created sales channel "${salesChannel.name}" (${salesChannel.id})`)
  } else {
    logger.info(`Sales channel "${salesChannel.name}" already exists (${salesChannel.id})`)
  }

  // 2. Store defaults (idempotent)
  const stores = await storeService.listStores()
  if (stores.length > 0) {
    const store = stores[0]
    await updateStoresWorkflow(container).run({
      input: {
        selector: { id: store.id },
        update: {
          name: storeName,
          supported_currencies: [
            {
              currency_code: "usd",
              is_default: true,
            },
          ],
          default_sales_channel_id: salesChannel.id,
        },
      },
    })
    logger.info(`Updated store "${storeName}" (${store.id}) with USD and default sales channel`)
  }

  // 3. US Region in USD (idempotent)
  const existingRegions = await regionService.listRegions({
    name: REGION_NAME,
  })
  let region = existingRegions[0]
  if (!region) {
    const enabledProviders = listEnabledPaymentProviderIds(process.env)
    const { result } = await createRegionsWorkflow(container).run({
      input: {
        regions: [
          {
            name: REGION_NAME,
            currency_code: "usd",
            countries: ["us"],
            ...(enabledProviders.length > 0 ? { payment_providers: enabledProviders } : {}),
          },
        ],
      },
    })
    region = result[0]
    logger.info(`Created region "${region.name}" (${region.currency_code.toUpperCase()}, ${region.id})`)
  } else {
    logger.info(`Region "${region.name}" already exists (${region.currency_code.toUpperCase()}, ${region.id})`)
  }

  // 4. Publishable API Key (idempotent)
  const existingKeys = await apiKeyService.listApiKeys({
    title: API_KEY_TITLE,
    type: "publishable",
  })
  let apiKey = existingKeys.find((k) => !k.revoked_at)
  if (!apiKey) {
    const { result } = await createApiKeysWorkflow(container).run({
      input: {
        api_keys: [
          {
            title: API_KEY_TITLE,
            type: "publishable",
            created_by: "",
          },
        ],
      },
    })
    apiKey = result[0]
    logger.info(`Created publishable API key "${apiKey.title}" (${apiKey.id})`)
  } else {
    logger.info(`Publishable API key "${apiKey.title}" already exists (${apiKey.id})`)
  }

  // 5. Link publishable API key to sales channel (idempotent)
  const { data: linkedKeys } = await query.graph({
    entity: "api_key",
    fields: ["id", "sales_channels_link.sales_channel_id"],
    filters: { id: apiKey.id },
  })
  const linkedChannelIds: string[] = (linkedKeys[0]?.sales_channels_link ?? []).map(
    (link: { sales_channel_id: string }) => link.sales_channel_id
  )
  if (!linkedChannelIds.includes(salesChannel.id)) {
    await linkSalesChannelsToApiKeyWorkflow(container).run({
      input: {
        id: apiKey.id,
        add: [salesChannel.id],
      },
    })
    logger.info(`Linked publishable API key ${apiKey.id} to sales channel ${salesChannel.id}`)
  } else {
    logger.info(`Publishable API key ${apiKey.id} already linked to sales channel ${salesChannel.id}`)
  }

  // 6. Write storefront .env.local (git-ignored) unless skipped (for example inside Docker)
  logger.info(`PUBLISHABLE_API_KEY=${apiKey.token}`)
  if (process.env.SKIP_WRITE_STOREFRONT_ENV !== "1") {
    const storefrontEnvPath = resolve(process.cwd(), "../storefront/.env.local")
    mkdirSync(dirname(storefrontEnvPath), { recursive: true })
    // Both apps must agree on these. Without them the storefront refuses cache refreshes and
    // signed calls from its own backend.
    const shared = ["STORE_URL", "REVALIDATE_SECRET", "BFF_AUTH_SECRET", "DEMO_CATALOG", "DEMO_DATA"]
    const generated: Record<string, string> = {
      MEDUSA_BACKEND_URL: backendUrl,
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: backendUrl,
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: apiKey.token,
      NEXT_PUBLIC_STORE_NAME: storeName,
    }
    for (const key of shared) {
      const value = process.env[key]
      if (value) generated[key] = value
    }
    // Keep anything a developer added by hand.
    const header = "# Generated by pnpm --filter backend run seed:base (git-ignored)"
    const kept = existsSync(storefrontEnvPath)
      ? readFileSync(storefrontEnvPath, "utf8")
          .split("\n")
          .filter((line) => line.trim() && line !== header && !(line.split("=")[0].trim() in generated))
      : []
    const envContent = [
      header,
      ...Object.entries(generated).map(([key, value]) => `${key}=${value}`),
      ...kept,
      "",
    ].join("\n")
    writeFileSync(storefrontEnvPath, envContent, "utf8")
    logger.info(`Wrote publishable API key to ${storefrontEnvPath}`)
  }

  // 7. Seed shipping options, tax table, region payment providers, and sample promotion (idempotent)
  await ensureCheckoutSeeded(container)
}
