import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { afterEach, describe, expect, it, vi } from "vitest"
import * as searchIndex from "../../lib/search-index"
import { POD_MODULE } from "../../modules/pod"

const workflowMocks = vi.hoisted(() => ({
  createProductCategoriesRun: vi.fn(),
  updateProductCategoriesRun: vi.fn(),
  createProductsRun: vi.fn(),
  updateProductsRun: vi.fn(),
}))

vi.mock("@medusajs/medusa/core-flows", () => ({
  createProductCategoriesWorkflow: () => ({ run: workflowMocks.createProductCategoriesRun }),
  updateProductCategoriesWorkflow: () => ({ run: workflowMocks.updateProductCategoriesRun }),
  createProductsWorkflow: () => ({ run: workflowMocks.createProductsRun }),
  updateProductsWorkflow: () => ({ run: workflowMocks.updateProductsRun }),
}))

import { runCatalogImport, withImportAdvisoryLock } from "../catalog-import"

const REAL_DATA_DIR = resolve(process.cwd(), "../../data")

function withMiniCatalog(fn: (dir: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "pod-import-test-"))
  cpSync(REAL_DATA_DIR, dir, { recursive: true })
  for (const f of ["apparel.json", "decor.json", "photo.json"]) {
    writeFileSync(join(dir, "designs", f), "[]\n")
  }
  const keepsake = JSON.parse(readFileSync(join(dir, "designs/keepsake.json"), "utf8")) as Array<{
    uid: string
    templates: string[]
  }>
  const oneMug = keepsake.find((d) => d.templates.includes("mug"))!
  writeFileSync(join(dir, "designs/keepsake.json"), JSON.stringify([oneMug], null, 2))
  for (const f of readdirSync(join(dir, "templates"))) {
    if (f !== "mug.json") unlinkSync(join(dir, "templates", f))
  }
  for (const csv of ["sample-us.csv", "merchize.csv"]) {
    const p = join(dir, "suppliers/sources", csv)
    const lines = readFileSync(p, "utf8").split("\n")
    writeFileSync(
      p,
      [lines[0], ...lines.slice(1).filter((l) => l.startsWith("mug,"))].join("\n") + "\n"
    )
  }
  return fn(dir).finally(() => rmSync(dir, { recursive: true, force: true }))
}

describe("catalog-import (T02-1, 2, 4, 5, 8, 12, 13, 14, 15, 17, 22)", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    workflowMocks.createProductCategoriesRun.mockReset()
    workflowMocks.updateProductCategoriesRun.mockReset()
    workflowMocks.createProductsRun.mockReset()
    workflowMocks.updateProductsRun.mockReset()
  })

  it("T02-15: acquires Postgres advisory lock on single connection and rejects concurrent live import", async () => {
    const queries: string[] = []
    let held = false
    const fakePg = {
      client: {
        async acquireConnection() {
          return {
            async query(sql: string) {
              queries.push(sql)
              if (sql.includes("pg_try_advisory_lock")) {
                if (held) return { rows: [{ locked: false }] }
                held = true
                return { rows: [{ locked: true }] }
              }
              if (sql.includes("pg_advisory_unlock")) {
                held = false
                return { rows: [{ pg_advisory_unlock: true }] }
              }
              return { rows: [] }
            },
          }
        },
        releaseConnection: vi.fn(),
      },
    }

    await withImportAdvisoryLock(fakePg, async () => {
      await expect(
        withImportAdvisoryLock(fakePg, async () => "should-not-run")
      ).rejects.toThrow(/Another live catalog import is already running/)
    })

    expect(held).toBe(false)
    expect(fakePg.client.releaseConnection).toHaveBeenCalledTimes(2)
    expect(queries.some((q) => q.includes("pg_advisory_unlock"))).toBe(true)
  })

  it("T02-1, 2, 4, 5, 8, 12, 13, 14, 17, 22: writes draft->links->publish, deactivates missing rows, prints per-entity counters, and syncs only changed products", async () => {
    await withMiniCatalog(async (dir) => {
      const eventOrder: string[] = []
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {})
      const syncSpy = vi
        .spyOn(searchIndex, "syncProductsInSearch")
        .mockResolvedValue({ indexed: 1, removed: 0 })

      workflowMocks.createProductCategoriesRun.mockImplementation(
        async ({ input }: { input: { product_categories: Array<{ handle: string }> } }) => ({
          result: input.product_categories.map((c) => ({ id: `cat_${c.handle}`, ...c })),
        })
      )
      workflowMocks.updateProductCategoriesRun.mockResolvedValue({ result: [] })
      workflowMocks.createProductsRun.mockImplementation(
        async ({
          input,
        }: {
          input: {
            products: Array<{
              handle: string
              status: string
              variants: Array<{ sku: string }>
            }>
          }
        }) => {
          const p = input.products[0]
          eventOrder.push(`createProduct:${p.handle}:${p.status}`)
          return { result: [{ id: `prod_${p.handle}`, ...p }] }
        }
      )
      workflowMocks.updateProductsRun.mockImplementation(
        async ({
          input,
        }: {
          input: { selector: { id: string }; update: { status?: string } }
        }) => {
          eventOrder.push(`updateProduct:${input.selector.id}:${input.update.status ?? "fields"}`)
          return { result: [] }
        }
      )

      const createdSources: Array<Record<string, unknown>> = []
      const updatedSources: Array<Record<string, unknown>> = []
      const updatedDesigns: Array<Record<string, unknown>> = []
      const pageCalls: Array<{ skip: number; take: number }> = []

      const podService = {
        async listPodTemplates(_f: unknown, cfg: { skip: number; take: number }) {
          pageCalls.push(cfg)
          return []
        },
        async createPodTemplates(p: Record<string, unknown>) {
          return { id: `podtpl_${p.handle}`, ...p }
        },
        async updatePodTemplates(p: Record<string, unknown>) {
          return p
        },
        async listPodSuppliers() {
          return []
        },
        async createPodSuppliers(p: Record<string, unknown>) {
          return { id: `podsup_${p.code}`, ...p }
        },
        async updatePodSuppliers(p: Record<string, unknown>) {
          return p
        },
        async listPodSupplySources() {
          return [
            {
              id: "podsrc_orphan",
              supplier_code: "sample-us",
              template_handle: "mug",
              variant_key: "Size=OLD",
              ship_from_country: "US",
              active: true,
            },
          ]
        },
        async createPodSupplySources(p: Record<string, unknown>) {
          createdSources.push(p)
          return { id: `podsrc_${createdSources.length}`, ...p }
        },
        async updatePodSupplySources(p: Record<string, unknown>) {
          updatedSources.push(p)
          return p
        },
        async listPodDesigns() {
          return [
            {
              id: "poddes_orphan",
              uid: "removed-design",
              title: "Removed",
              pitch: "Removed",
              status: "ready",
            },
          ]
        },
        async createPodDesigns(p: Record<string, unknown>) {
          return { id: `poddes_${p.uid}`, ...p }
        },
        async updatePodDesigns(p: Record<string, unknown>) {
          updatedDesigns.push(p)
          return p
        },
      }

      const linkService = {
        async create(payload: Record<string, Record<string, string>>) {
          eventOrder.push(`link.create:${Object.keys(payload[POD_MODULE])[0]}`)
        },
        async dismiss(payload: Record<string, Record<string, string>>) {
          eventOrder.push(`link.dismiss:${Object.keys(payload[POD_MODULE])[0]}`)
        },
      }

      const container = {
        resolve(key: string) {
          if (key === ContainerRegistrationKeys.LOGGER) return { info: vi.fn(), error: vi.fn() }
          if (key === POD_MODULE) return podService
          if (key === Modules.PRODUCT) {
            return {
              async listProductCategories() {
                return []
              },
            }
          }
          if (key === Modules.SALES_CHANNEL) {
            return {
              async listSalesChannels() {
                return [{ id: "sc_default", name: "Default Sales Channel" }]
              },
            }
          }
          if (key === ContainerRegistrationKeys.LINK) return linkService
          if (key === ContainerRegistrationKeys.QUERY) {
            return {
              async graph() {
                return {
                  data: [
                    {
                      id: "prod_removed",
                      handle: "removed-mug",
                      title: "Removed Mug",
                      status: "published",
                      pod_template: { id: "podtpl_mug", handle: "mug" },
                      pod_design: { id: "poddes_orphan", uid: "removed-design" },
                    },
                  ],
                }
              },
            }
          }
          throw new Error(`Unexpected resolve ${key}`)
        },
      } as unknown as MedusaContainer

      const result = await runCatalogImport(container, { isLive: true, dataDir: dir })

      // T02-12: paged with batchSize 200
      expect(pageCalls[0]).toEqual({ skip: 0, take: 200 })

      // T02-5: supply sources stored with integer cost_minor
      expect(createdSources.length).toBeGreaterThan(0)
      expect(Number.isInteger(createdSources[0].cost_minor)).toBe(true)

      // T02-13: create as draft -> create links -> publish last!
      const createIdx = eventOrder.findIndex(
        (e) => e.startsWith("createProduct:") && e.endsWith(":draft")
      )
      const tplLinkIdx = eventOrder.indexOf("link.create:pod_template_id")
      const desLinkIdx = eventOrder.indexOf("link.create:pod_design_id")
      const pubIdx = eventOrder.findIndex((e) =>
        e.startsWith("updateProduct:prod_garden-mug:published")
      )
      expect(createIdx).toBeGreaterThanOrEqual(0)
      expect(tplLinkIdx).toBeGreaterThan(createIdx)
      expect(desLinkIdx).toBeGreaterThan(createIdx)
      expect(pubIdx).toBeGreaterThan(tplLinkIdx)
      expect(pubIdx).toBeGreaterThan(desLinkIdx)

      // T02-14: missing supply source, design, and product deactivated/unpublished
      expect(updatedSources).toContainEqual({ id: "podsrc_orphan", active: false })
      expect(updatedDesigns).toContainEqual({ id: "poddes_orphan", status: "draft" })
      expect(eventOrder).toContain("updateProduct:prod_removed:draft")
      expect(result.totals.deactivated).toBe(3)

      // T02-17: per-entity counter lines printed before final IMPORT line
      const printed = logSpy.mock.calls.map((c) => String(c[0]))
      expect(printed.some((l) => l.startsWith("IMPORT products:"))).toBe(true)
      expect(printed.some((l) => l.startsWith("IMPORT supply_sources:"))).toBe(true)
      expect(printed[printed.length - 1]).toMatch(
        /^IMPORT: created=\d+ updated=\d+ unchanged=\d+ deactivated=3$/
      )

      // T02-22: incremental sync called with only affected products
      expect(syncSpy).toHaveBeenCalledTimes(1)
      expect(result.syncedProductIds).toContain("prod_garden-mug")
      expect(result.syncedProductIds).toContain("prod_removed")
    })
  })

  it("T02-1, 2, 13: migrates existing variant by option values (not SKU) and creates replacement link before dismissing old link", async () => {
    await withMiniCatalog(async (dir) => {
      const linkEvents: string[] = []
      const updatedPayloads: Array<Record<string, unknown>> = []
      vi.spyOn(console, "log").mockImplementation(() => {})
      vi.spyOn(searchIndex, "syncProductsInSearch").mockResolvedValue({ indexed: 1, removed: 0 })

      workflowMocks.createProductCategoriesRun.mockImplementation(
        async ({ input }: { input: { product_categories: Array<{ handle: string }> } }) => ({
          result: input.product_categories.map((c) => ({ id: `cat_${c.handle}`, ...c })),
        })
      )
      workflowMocks.updateProductCategoriesRun.mockResolvedValue({ result: [] })
      workflowMocks.updateProductsRun.mockImplementation(
        async ({ input }: { input: { update: Record<string, unknown> } }) => {
          updatedPayloads.push(input.update)
          return { result: [] }
        }
      )

      const podService = {
        async listPodTemplates() {
          return [{ id: "podtpl_new_mug", handle: "mug", version: 1 }]
        },
        async updatePodTemplates(p: Record<string, unknown>) {
          return p
        },
        async listPodSuppliers() {
          return []
        },
        async createPodSuppliers(p: Record<string, unknown>) {
          return { id: `podsup_${p.code}`, ...p }
        },
        async listPodSupplySources() {
          return []
        },
        async createPodSupplySources(p: Record<string, unknown>) {
          return { id: "podsrc_1", ...p }
        },
        async listPodDesigns() {
          return [{ id: "poddes_garden", uid: "garden", status: "ready" }]
        },
        async updatePodDesigns(p: Record<string, unknown>) {
          return p
        },
      }

      const container = {
        resolve(key: string) {
          if (key === ContainerRegistrationKeys.LOGGER) return { info: vi.fn(), error: vi.fn() }
          if (key === POD_MODULE) return podService
          if (key === Modules.PRODUCT) {
            return {
              async listProductCategories() {
                return []
              },
            }
          }
          if (key === Modules.SALES_CHANNEL) {
            return {
              async listSalesChannels() {
                return [{ id: "sc_default", name: "Default Sales Channel" }]
              },
            }
          }
          if (key === ContainerRegistrationKeys.LINK) {
            return {
              async create(p: Record<string, Record<string, string>>) {
                linkEvents.push(`create:${p[POD_MODULE].pod_template_id}`)
              },
              async dismiss(p: Record<string, Record<string, string>>) {
                linkEvents.push(`dismiss:${p[POD_MODULE].pod_template_id}`)
              },
            }
          }
          if (key === ContainerRegistrationKeys.QUERY) {
            return {
              async graph() {
                return {
                  data: [
                    {
                      id: "prod_existing_mug",
                      handle: "garden-mug",
                      title: "Grandma's Garden Name Mug",
                      status: "published",
                      sales_channels: [{ id: "sc_default" }],
                      variants: [
                        {
                          id: "var_existing_11oz",
                          sku: "OLD-TRUNCATED-SKU",
                          title: "11 oz",
                          options: [{ value: "11 oz", option: { title: "Size" } }],
                          prices: [{ amount: 19.95, currency_code: "usd" }],
                        },
                      ],
                      pod_template: { id: "podtpl_old_mug", handle: "mug" },
                      pod_design: { id: "poddes_garden", uid: "garden" },
                    },
                  ],
                }
              },
            }
          }
          throw new Error(`Unexpected resolve ${key}`)
        },
      } as unknown as MedusaContainer

      await runCatalogImport(container, { isLive: true, dataDir: dir })

      // Matched existing variant by option value Size=11 oz (preserved var_existing_11oz id!) and updated SKU to full slug
      const variantUpdate = updatedPayloads[0].variants as Array<{
        id?: string
        sku: string
        options: Record<string, string>
      }>
      const v11 = variantUpdate.find((v) => v.options.Size === "11 oz")!
      expect(v11.id).toBe("var_existing_11oz")
      expect(v11.sku).toBe("POD-GARDEN-MUG-11-OZ")

      // Replacement link created BEFORE old link dismissed
      expect(linkEvents).toEqual(["create:podtpl_new_mug", "dismiss:podtpl_old_mug"])
    })
  })
})
