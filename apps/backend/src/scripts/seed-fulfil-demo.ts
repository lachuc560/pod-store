import type { ExecArgs } from "@medusajs/framework/types"
import { computeConfigFingerprint, type PersonaliserConfig } from "@pod-store/personalizer"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import type { OrderGraphRow } from "../lib/order-confirmation-builder"
import { runOrderFulfilment } from "../modules/fulfil/workflow"
import { POD_MODULE } from "../modules/pod"
import type PodModuleService from "../modules/pod/service"

/**
 * Generates a realistic multi-supplier split test order (ornament -> sample-us, plaque -> merchize)
 * using live DB suppliers & supply sources, rendering print PNGs to logs/fulfil/print/ and writing
 * two dry-run payload files to logs/fulfil/. Idempotent when re-run.
 */
export default async function seedFulfilDemo({ container }: ExecArgs) {
  const podService = container.resolve(POD_MODULE) as PodModuleService
  const dataDir = resolve(process.cwd(), "../../data")

  const ornTpl = JSON.parse(
    readFileSync(resolve(dataDir, "templates/ornament.json"), "utf8")
  ) as {
    handle: string
    version: number
    print_area: Record<string, unknown>
    personaliser_config: PersonaliserConfig
  }
  const plqTpl = JSON.parse(
    readFileSync(resolve(dataDir, "templates/plaque.json"), "utf8")
  ) as {
    handle: string
    version: number
    print_area: Record<string, unknown>
    personaliser_config: PersonaliserConfig
  }

  const ensureSnapshot = async (
    tpl: typeof ornTpl,
    variantId: string,
    answers: Record<string, unknown>
  ): Promise<string> => {
    const fp = computeConfigFingerprint(tpl.personaliser_config)
    const existing = await podService.listPersonalisationSnapshots(
      { template_handle: tpl.handle, variant_id: variantId, config_fingerprint: fp },
      { take: 1 }
    )
    if (existing[0]) return existing[0].id
    const created = await podService.createPersonalisationSnapshots({
      template_handle: tpl.handle,
      template_version: tpl.version,
      config_fingerprint: fp,
      variant_id: variantId,
      resolved_config: {
        ...tpl.personaliser_config,
        print_area: tpl.print_area,
      } as unknown as Record<string, unknown>,
      canonical_answers: answers,
      selected_supply_source: null,
      low_resolution: false,
    })
    return created.id
  }

  const ornSnapId = await ensureSnapshot(ornTpl, "var_demo_orn_3in", {
    name: "The Miller Family",
  })
  const plqSnapId = await ensureSnapshot(plqTpl, "var_demo_plq_5x7", {
    title: "Our Favorite Song",
  })

  const demoOrder: OrderGraphRow = {
    id: "order_t06_fixes_split_demo",
    display_id: 6002,
    email: "demo-shopper@example.com",
    currency_code: "usd",
    status: "pending",
    payment_status: "captured",
    created_at: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
    shipping_address: {
      first_name: "Jordan",
      last_name: "Miller",
      address_1: "742 Evergreen Terrace",
      city: "Austin",
      province: "TX",
      postal_code: "78701",
      country_code: "US",
    },
    items: [
      {
        id: "li_demo_fix_orn_1",
        title: "Family Wreath Ceramic Ornament",
        variant_title: "3 in",
        variant_id: "var_demo_orn_3in",
        quantity: 1,
        unit_price: 14.95,
        subtotal: 14.95,
        metadata: {
          _template: "ornament@1",
          _snapshot: ornSnapId,
          _data: { name: "The Miller Family" },
        },
      },
      {
        id: "li_demo_fix_plq_1",
        title: "Personalized Acrylic Song Plaque",
        variant_title: "5 x 7 in",
        variant_id: "var_demo_plq_5x7",
        quantity: 1,
        unit_price: 29.95,
        subtotal: 29.95,
        metadata: {
          _template: "plaque@1",
          _snapshot: plqSnapId,
          _data: { title: "Our Favorite Song" },
        },
      },
    ],
  }

  const result = await runOrderFulfilment(container, demoOrder.id, {
    bypassCancellationWindow: true,
    isFixtureOrder: true,
    loadOrder: async () => demoOrder,
    loadVariantInfo: async (vid) =>
      vid === "var_demo_orn_3in"
        ? { templateHandle: "ornament", variantKey: "Size=3 in", printMode: "text-only" }
        : { templateHandle: "plaque", variantKey: "Size=5 x 7 in", printMode: "text-only" },
  })

  console.log(
    `FULFIL DEMO: order=${result.orderId} status=${result.status} requests=${result.requestCount} submitted=${result.submittedCount} failed=${result.failedCount} revenue=${result.revenueMinor} cost=${result.costMinor} margin=${result.marginMinor}`
  )
}
