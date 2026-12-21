import { MedusaService } from "@medusajs/framework/utils"
import NewsletterSubscriber from "./models/newsletter-subscriber"
import PodCartReminder from "./models/cart-reminder"
import PersonalisationSnapshot from "./models/personalisation-snapshot"
import PodDesign from "./models/design"
import PodIdempotencyKey from "./models/idempotency-key"
import PodSupplier from "./models/supplier"
import PodSupplySource from "./models/supply-source"
import PodTemplate from "./models/template"
import PodUpload from "./models/upload"
import PodWebhookEvent from "./models/webhook-event"
import PostOrderTask from "./models/post-order-task"
import {
  type SelectSupplySourceInput,
  selectSupplySourceFromList,
  type SupplySourceCandidate,
} from "./supply-selection"

const PAGE_SIZE = 200

class PodModuleService extends MedusaService({
  PodTemplate,
  PodSupplier,
  PodSupplySource,
  PodDesign,
  NewsletterSubscriber,
  PodCartReminder,
  PersonalisationSnapshot,
  PodUpload,
  PodWebhookEvent,
  PodIdempotencyKey,
  PostOrderTask,
}) {
  async listAllPodSuppliers(): Promise<
    Array<{
      id: string
      code: string
      name: string
      adapter_key: string
      mode: "dry-run" | "manual" | "live"
      active: boolean
      ship_from_countries: unknown
      submissions_paused: boolean
      consecutive_poll_failures: number
      supplier_unreachable: boolean
      last_poll_error: string | null
      last_poll_error_at: Date | null
    }>
  > {
    const out: Array<{
      id: string
      code: string
      name: string
      adapter_key: string
      mode: "dry-run" | "manual" | "live"
      active: boolean
      ship_from_countries: unknown
      submissions_paused: boolean
      consecutive_poll_failures: number
      supplier_unreachable: boolean
      last_poll_error: string | null
      last_poll_error_at: Date | null
    }> = []
    let skip = 0
    while (true) {
      const batch = await this.listPodSuppliers({}, { skip, take: PAGE_SIZE })
      for (const s of batch) {
        out.push({
          id: s.id,
          code: s.code,
          name: s.name,
          adapter_key: s.adapter_key,
          mode: (s.mode as "dry-run" | "manual" | "live") || "dry-run",
          active: Boolean(s.active),
          ship_from_countries: s.ship_from_countries,
          submissions_paused: Boolean(s.submissions_paused),
          consecutive_poll_failures: Number(s.consecutive_poll_failures || 0),
          supplier_unreachable: Boolean(s.supplier_unreachable),
          last_poll_error: s.last_poll_error ?? null,
          last_poll_error_at: s.last_poll_error_at ?? null,
        })
      }
      if (batch.length < PAGE_SIZE) break
      skip += PAGE_SIZE
    }
    return out
  }

  async listAllSupplySourcesForTemplates(
    templateHandles?: string[]
  ): Promise<SupplySourceCandidate[]> {
    const suppliers = await this.listAllPodSuppliers()
    const activeSuppliers = new Set(suppliers.filter((s) => s.active).map((s) => s.code))
    const results: SupplySourceCandidate[] = []

    const handleChunks: Array<string[] | undefined> = []
    if (templateHandles) {
      const unique = [...new Set(templateHandles.filter(Boolean))]
      if (unique.length === 0) return []
      for (let i = 0; i < unique.length; i += PAGE_SIZE) {
        handleChunks.push(unique.slice(i, i + PAGE_SIZE))
      }
    } else {
      handleChunks.push(undefined)
    }

    for (const chunk of handleChunks) {
      let skip = 0
      while (true) {
        const filter = chunk ? { template_handle: chunk } : {}
        const batch = await this.listPodSupplySources(filter, { skip, take: PAGE_SIZE })
        for (const s of batch) {
          results.push({
            id: s.id,
            template_handle: s.template_handle,
            variant_key: s.variant_key,
            supplier_code: s.supplier_code,
            supplier_sku: s.supplier_sku,
            cost_minor: Number(s.cost_minor),
            currency: s.currency,
            production_days_min: s.production_days_min,
            production_days_max: s.production_days_max,
            ship_from_country: s.ship_from_country,
            destination_countries: Array.isArray(s.destination_countries)
              ? (s.destination_countries as unknown as string[])
              : [],
            priority: s.priority,
            active: Boolean(s.active),
            supplier_active: activeSuppliers.has(s.supplier_code),
            placeholder: Boolean(s.placeholder),
          })
        }
        if (batch.length < PAGE_SIZE) break
        skip += PAGE_SIZE
      }
    }
    return results
  }

  async selectSupplySource(
    input: SelectSupplySourceInput
  ): Promise<SupplySourceCandidate | null> {
    const suppliers = await this.listAllPodSuppliers()
    const activeSuppliers = new Set(suppliers.filter((s) => s.active).map((s) => s.code))

    const rows: SupplySourceCandidate[] = []
    let skip = 0
    while (true) {
      const batch = await this.listPodSupplySources(
        {
          template_handle: input.templateHandle,
          variant_key: input.variantKey,
          active: true,
        },
        { skip, take: PAGE_SIZE }
      )
      for (const s of batch) {
        rows.push({
          id: s.id,
          template_handle: s.template_handle,
          variant_key: s.variant_key,
          supplier_code: s.supplier_code,
          supplier_sku: s.supplier_sku,
          cost_minor: Number(s.cost_minor),
          currency: s.currency,
          production_days_min: s.production_days_min,
          production_days_max: s.production_days_max,
          ship_from_country: s.ship_from_country,
          destination_countries: Array.isArray(s.destination_countries)
            ? (s.destination_countries as unknown as string[])
            : [],
          priority: s.priority,
          active: Boolean(s.active),
          supplier_active: activeSuppliers.has(s.supplier_code),
          placeholder: Boolean(s.placeholder),
        })
      }
      if (batch.length < PAGE_SIZE) break
      skip += PAGE_SIZE
    }

    return selectSupplySourceFromList(rows, input)
  }
}

export default PodModuleService
