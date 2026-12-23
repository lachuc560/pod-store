import type { ExecArgs, MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  createLocationFulfillmentSetWorkflow,
  createPromotionsWorkflow,
  createShippingOptionsWorkflow,
  createShippingProfilesWorkflow,
  createStockLocationsWorkflow,
  createTaxRatesWorkflow,
  createTaxRegionsWorkflow,
  linkSalesChannelsToStockLocationWorkflow,
  updateRegionsWorkflow,
  updateShippingOptionsWorkflow,
  updateTaxRegionsWorkflow,
} from "@medusajs/medusa/core-flows"
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { listEnabledPaymentProviderIds } from "../lib/payment-config"
import { loadShippingTable } from "../lib/delivery-estimate"

export interface TaxProvinceEntry {
  province_code: string
  name: string
  code: string
  rate: number
  placeholder?: boolean
}

export interface TaxRegionEntry {
  country_code: string
  default_rate: {
    name: string
    code: string
    rate: number
    placeholder?: boolean
  }
  provinces?: TaxProvinceEntry[]
}

export interface TaxTableFile {
  placeholder: boolean
  note?: string
  regions: TaxRegionEntry[]
}

export function loadTaxTable(dataDir = resolve(process.cwd(), "../../data")): TaxTableFile {
  return JSON.parse(readFileSync(join(dataDir, "tax.json"), "utf8")) as TaxTableFile
}

const STOCK_LOCATION_NAME = "US Fulfillment Hub"
const FULFILLMENT_SET_NAME = "US Shipping"
const SERVICE_ZONE_NAME = "United States"
const SHIPPING_PROFILE_NAME = "Default Shipping Profile"
const STANDARD_SHIPPING_NAME = "Standard US Shipping"
const MANUAL_FULFILLMENT_PROVIDER_ID = "manual_manual"
// Registered in medusa-config.ts (fulfillment module, id "pod") from src/modules/pod-shipping.
// Medusa ids a provider as identifier_id.
export const POD_STANDARD_FULFILLMENT_PROVIDER_ID = "pod-standard_pod"
const TEST_PROMO_CODE = "WELCOME10"

export async function ensureCheckoutSeeded(
  container: MedusaContainer,
  dataDir = resolve(process.cwd(), "../../data")
): Promise<void> {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const regionService = container.resolve(Modules.REGION)
  const salesChannelService = container.resolve(Modules.SALES_CHANNEL)
  const stockLocationService = container.resolve(Modules.STOCK_LOCATION)
  const fulfillmentService = container.resolve(Modules.FULFILLMENT)
  const taxService = container.resolve(Modules.TAX)
  const promotionService = container.resolve(Modules.PROMOTION)
  const link = container.resolve(ContainerRegistrationKeys.LINK)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  // 1. Update US Region with currently enabled payment providers
  const regions = await regionService.listRegions({ name: "United States" })
  const usRegion = regions[0]
  if (!usRegion) {
    throw new Error("United States region not found. Run seed:base first.")
  }

  const enabledProviders = listEnabledPaymentProviderIds(process.env)
  if (enabledProviders.length > 0) {
    await updateRegionsWorkflow(container).run({
      input: {
        selector: { id: usRegion.id },
        update: {
          payment_providers: enabledProviders,
          automatic_taxes: true,
        },
      },
    })
    logger.info(
      `Updated region "${usRegion.name}" payment_providers=[${enabledProviders.join(", ")}] automatic_taxes=true`
    )
  }

  // 2. Stock Location linked to Default Sales Channel and manual fulfillment provider
  const channels = await salesChannelService.listSalesChannels({ name: "Default Sales Channel" })
  const salesChannel = channels[0]

  const existingLocations = await stockLocationService.listStockLocations({
    name: STOCK_LOCATION_NAME,
  })
  let stockLocation = existingLocations[0]
  if (!stockLocation) {
    const { result } = await createStockLocationsWorkflow(container).run({
      input: {
        locations: [
          {
            name: STOCK_LOCATION_NAME,
            address: {
              city: "Austin",
              country_code: "us",
              address_1: "100 Workshop Way",
              province: "TX",
              postal_code: "78701",
            },
          },
        ],
      },
    })
    stockLocation = result[0]
    logger.info(`Created stock location "${stockLocation.name}" (${stockLocation.id})`)
  }

  if (salesChannel) {
    const { data: scLocs } = await query.graph({
      entity: "stock_location",
      fields: ["id", "sales_channels.id"],
      filters: { id: stockLocation.id },
    })
    const linkedScIds = (
      (scLocs[0] as { sales_channels?: Array<{ id: string }> } | undefined)?.sales_channels || []
    ).map((sc) => sc.id)
    if (!linkedScIds.includes(salesChannel.id)) {
      await linkSalesChannelsToStockLocationWorkflow(container).run({
        input: {
          id: stockLocation.id,
          add: [salesChannel.id],
        },
      })
      logger.info(`Linked stock location ${stockLocation.id} to sales channel ${salesChannel.id}`)
    }
  }

  // Ensure manual fulfillment provider is linked to stock location
  const { data: locProviders } = await query.graph({
    entity: "stock_location",
    fields: ["id", "fulfillment_providers.id"],
    filters: { id: stockLocation.id },
  })
  const linkedProviderIds = (
    (locProviders[0] as { fulfillment_providers?: Array<{ id: string }> } | undefined)
      ?.fulfillment_providers || []
  ).map((fp) => fp.id)
  for (const providerId of [MANUAL_FULFILLMENT_PROVIDER_ID, POD_STANDARD_FULFILLMENT_PROVIDER_ID]) {
    if (!linkedProviderIds.includes(providerId)) {
      await link.create({
        [Modules.STOCK_LOCATION]: { stock_location_id: stockLocation.id },
        [Modules.FULFILLMENT]: { fulfillment_provider_id: providerId },
      })
      logger.info(`Linked fulfillment provider ${providerId} to stock location`)
    }
  }

  // 3. Fulfillment Set & Service Zone (idempotent)
  const existingSets = await fulfillmentService.listFulfillmentSets(
    { name: FULFILLMENT_SET_NAME },
    { relations: ["service_zones", "service_zones.geo_zones"] }
  )
  let fulfillmentSet = existingSets[0]
  if (!fulfillmentSet) {
    await createLocationFulfillmentSetWorkflow(container).run({
      input: {
        location_id: stockLocation.id,
        fulfillment_set_data: {
          name: FULFILLMENT_SET_NAME,
          type: "shipping",
        },
      },
    })
    const refreshed = await fulfillmentService.listFulfillmentSets(
      { name: FULFILLMENT_SET_NAME },
      { relations: ["service_zones", "service_zones.geo_zones"] }
    )
    fulfillmentSet = refreshed[0]
    logger.info(`Created fulfillment set "${FULFILLMENT_SET_NAME}" (${fulfillmentSet.id})`)
  }

  let serviceZone = fulfillmentSet.service_zones?.find((z) => z.name === SERVICE_ZONE_NAME)
  if (!serviceZone) {
    const createdZones = await fulfillmentService.createServiceZones([
      {
        name: SERVICE_ZONE_NAME,
        fulfillment_set_id: fulfillmentSet.id,
        geo_zones: [{ country_code: "us", type: "country" }],
      },
    ])
    serviceZone = createdZones[0]
    logger.info(`Created service zone "${SERVICE_ZONE_NAME}" (${serviceZone.id})`)
  }

  // 4. Default Shipping Profile (idempotent)
  const existingProfiles = await fulfillmentService.listShippingProfiles({ type: "default" })
  let shippingProfile = existingProfiles[0]
  if (!shippingProfile) {
    const { result } = await createShippingProfilesWorkflow(container).run({
      input: {
        data: [
          {
            name: SHIPPING_PROFILE_NAME,
            type: "default",
          },
        ],
      },
    })
    shippingProfile = result[0]
    logger.info(`Created shipping profile "${shippingProfile.name}" (${shippingProfile.id})`)
  }

  // 5. Shipping Options seeded idempotently from data/shipping.json
  const shippingTable = loadShippingTable(dataDir)
  const usStandardRate = shippingTable.rates?.US?.standard
  if (typeof usStandardRate !== "number" || !Number.isFinite(usStandardRate)) {
    throw new Error("data/shipping.json is missing numeric rates.US.standard")
  }

  const existingOptions = await fulfillmentService.listShippingOptions({
    service_zone: { id: serviceZone.id },
  })
  // Standard shipping is priced live by the pod-standard provider through
  // quoteStandardShipping (lib/cart-quote.ts): data/shipping.json rate, free at or above
  // data/site.json freeShippingThreshold after discounts. No amount is stored here, so
  // the cart promise and the checkout charge read the same files.
  const standardOpt = existingOptions.find((o) => o.name === STANDARD_SHIPPING_NAME)
  if (!standardOpt) {
    await createShippingOptionsWorkflow(container).run({
      input: [
        {
          name: STANDARD_SHIPPING_NAME,
          price_type: "calculated",
          provider_id: POD_STANDARD_FULFILLMENT_PROVIDER_ID,
          service_zone_id: serviceZone.id,
          shipping_profile_id: shippingProfile.id,
          data: { id: "pod-standard" },
          type: {
            label: "Standard",
            description: "Printed to order and shipped with tracking.",
            code: "standard-us",
          },
          rules: [
            {
              attribute: "enabled_in_store",
              value: "true",
              operator: "eq",
            },
            {
              attribute: "is_return",
              value: "false",
              operator: "eq",
            },
          ],
        },
      ],
    })
    logger.info(`Created shipping option "${STANDARD_SHIPPING_NAME}" (calculated, base $${usStandardRate.toFixed(2)})`)
  } else if (
    standardOpt.price_type !== "calculated" ||
    standardOpt.provider_id !== POD_STANDARD_FULFILLMENT_PROVIDER_ID
  ) {
    await updateShippingOptionsWorkflow(container).run({
      input: [
        {
          id: standardOpt.id,
          price_type: "calculated",
          provider_id: POD_STANDARD_FULFILLMENT_PROVIDER_ID,
          data: { id: "pod-standard" },
        },
      ],
    })
    logger.info(`Switched shipping option "${STANDARD_SHIPPING_NAME}" to calculated pricing`)
  } else {
    logger.info(`Verified shipping option "${STANDARD_SHIPPING_NAME}" (calculated)`)
  }

  const PREMIUM_SHIPPING_NAME = "Premium Shipping"
  const premiumMethodEnabled = Boolean(
    shippingTable.methods?.some((m) => m.code === "premium")
  )
  const usPremiumRate = shippingTable.rates?.US?.premium
  const premiumOpt = existingOptions.find((o) => o.name === PREMIUM_SHIPPING_NAME)
  if (
    premiumMethodEnabled &&
    typeof usPremiumRate === "number" &&
    Number.isFinite(usPremiumRate)
  ) {
    if (!premiumOpt) {
      await createShippingOptionsWorkflow(container).run({
        input: [
          {
            name: PREMIUM_SHIPPING_NAME,
            price_type: "flat",
            provider_id: MANUAL_FULFILLMENT_PROVIDER_ID,
            service_zone_id: serviceZone.id,
            shipping_profile_id: shippingProfile.id,
            type: {
              label: "Premium",
              description: "Priority carrier handling once printing finishes.",
              code: "premium-us",
            },
            prices: [
              {
                currency_code: "usd",
                amount: usPremiumRate,
              },
              {
                region_id: usRegion.id,
                amount: usPremiumRate,
              },
            ],
            rules: [
              {
                attribute: "enabled_in_store",
                value: "true",
                operator: "eq",
              },
              {
                attribute: "is_return",
                value: "false",
                operator: "eq",
              },
            ],
          },
        ],
      })
      logger.info(`Created shipping option "${PREMIUM_SHIPPING_NAME}" ($${usPremiumRate.toFixed(2)})`)
    } else {
      await updateShippingOptionsWorkflow(container).run({
        input: [
          {
            id: premiumOpt.id,
            prices: [
              {
                currency_code: "usd",
                amount: usPremiumRate,
              },
              {
                region_id: usRegion.id,
                amount: usPremiumRate,
              },
            ],
          },
        ],
      })
      logger.info(`Verified shipping option "${PREMIUM_SHIPPING_NAME}" ($${usPremiumRate.toFixed(2)})`)
    }
  } else if (premiumOpt) {
    await fulfillmentService.deleteShippingOptions([premiumOpt.id])
    logger.info(`Removed disabled shipping option "${PREMIUM_SHIPPING_NAME}" (${premiumOpt.id})`)
  }

  // 6. Link all existing products without a shipping profile to the default shipping profile (batched)
  let skip = 0
  const pageSize = 100
  while (true) {
    const { data: products } = await query.graph({
      entity: "product",
      fields: ["id", "shipping_profile.id"],
      pagination: { skip, take: pageSize },
    })
    if (!products.length) break
    const toLink = (products as Array<{ id: string; shipping_profile?: { id: string } | null }>)
      .filter((p) => !p.shipping_profile?.id)
      .map((p) => ({
        [Modules.PRODUCT]: { product_id: p.id },
        [Modules.FULFILLMENT]: { shipping_profile_id: shippingProfile.id },
      }))
    if (toLink.length > 0) {
      await link.create(toLink)
      logger.info(`Linked ${toLink.length} products to shipping profile ${shippingProfile.id}`)
    }
    if (products.length < pageSize) break
    skip += pageSize
  }

  // 7. Tax Regions and Placeholder Rates from data/tax.json (idempotent)
  const taxTable = loadTaxTable(dataDir)
  for (const reg of taxTable.regions) {
    const countryCode = reg.country_code.toLowerCase()
    const existingTaxRegions = await taxService.listTaxRegions({
      country_code: countryCode,
    })
    let parentTaxRegion = existingTaxRegions.find((r) => !r.province_code)
    if (!parentTaxRegion) {
      const { result } = await createTaxRegionsWorkflow(container).run({
        input: [
          {
            country_code: countryCode,
            provider_id: "tp_system",
            default_tax_rate: {
              name: reg.default_rate.name,
              code: reg.default_rate.code,
              rate: reg.default_rate.rate,
              metadata: { placeholder: Boolean(taxTable.placeholder || reg.default_rate.placeholder) },
            },
          },
        ],
      })
      parentTaxRegion = result[0]
      logger.info(
        `Created tax region "${countryCode}" with placeholder default rate ${reg.default_rate.rate}%`
      )
    } else {
      if (!parentTaxRegion.provider_id) {
        await updateTaxRegionsWorkflow(container).run({
          input: [{ id: parentTaxRegion.id, provider_id: "tp_system" }],
        })
      }
      const existingRates = await taxService.listTaxRates({
        tax_region_id: parentTaxRegion.id,
      })
      const hasDefaultRate = existingRates.some((r) => r.is_default)
      if (!hasDefaultRate) {
        await createTaxRatesWorkflow(container).run({
          input: [
            {
              tax_region_id: parentTaxRegion.id,
              name: reg.default_rate.name,
              code: reg.default_rate.code,
              rate: reg.default_rate.rate,
              is_default: true,
              metadata: { placeholder: Boolean(taxTable.placeholder || reg.default_rate.placeholder) },
            },
          ],
        })
      }
    }

    for (const prov of reg.provinces || []) {
      const provCode = prov.province_code.toLowerCase()
      const existingProv = await taxService.listTaxRegions({
        country_code: countryCode,
        province_code: provCode,
      })
      if (existingProv.length === 0) {
        await createTaxRegionsWorkflow(container).run({
          input: [
            {
              country_code: countryCode,
              province_code: provCode,
              parent_id: parentTaxRegion.id,
              default_tax_rate: {
                name: prov.name,
                code: prov.code,
                rate: prov.rate,
                metadata: { placeholder: Boolean(taxTable.placeholder || prov.placeholder) },
              },
            },
          ],
        })
      }
    }
  }
  logger.info(`Tax table seeded idempotently from data/tax.json (placeholder=${taxTable.placeholder})`)

  // 8. Seed a test promotion code (WELCOME10 = 10% off items) idempotently for discount testing
  const existingPromos = await promotionService.listPromotions({ code: TEST_PROMO_CODE })
  if (existingPromos.length === 0) {
    await createPromotionsWorkflow(container).run({
      input: {
        promotionsData: [
          {
            code: TEST_PROMO_CODE,
            type: "standard",
            status: "active",
            is_automatic: false,
            application_method: {
              type: "percentage",
              target_type: "items",
              allocation: "across",
              value: 10,
              currency_code: "usd",
            },
          },
        ],
      },
    })
    logger.info(`Created sample promotion "${TEST_PROMO_CODE}" (10% off items)`)
  }
}

export default async function seedCheckout({ container }: ExecArgs) {
  await ensureCheckoutSeeded(container)
}
