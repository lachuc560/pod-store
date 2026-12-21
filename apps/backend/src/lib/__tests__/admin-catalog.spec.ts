import { Modules } from "@medusajs/framework/utils"
import sharp from "sharp"
import { describe, expect, it } from "vitest"
import {
  evaluateDesignPublishability,
  loadCatalogFacets,
  parseBulkCatalogPayload,
  validateAdminDesignInput,
  type PodTemplateRecord,
} from "../admin-catalog"
import { loadValidatedPrintArtFromStorage } from "../../modules/fulfil/print-builder"
import { normalizeCatalogImageUrl } from "../../scripts/catalog-import"

const SAMPLE_TEMPLATE: PodTemplateRecord = {
  id: "podtpl_mug",
  handle: "mug",
  version: 1,
  name: "Classic Ceramic Mug",
  product_type: "mug",
  category_path: "drinkware/mug",
  print_area: { width_in: 8.5, height_in: 3.5, dpi: 100 },
  personaliser_config: {
    version: 1,
    fields: [{ id: "name", type: "text", label: "Name", maxLength: 20 }],
    layers: [],
  },
  option_axes: [{ name: "Size", values: ["11 oz"] }],
}

const TEMPLATES_MAP = new Map([[SAMPLE_TEMPLATE.handle, SAMPLE_TEMPLATE]])
const PRICING_MAP = new Map([["mug", { currency: "USD", base_price: 16.95 }]])
const SUPPLY_SOURCES = [
  {
    id: "src_1",
    template_handle: "mug",
    variant_key: "Size=11 oz",
    supplier_code: "merchize",
    supplier_sku: "MUG-11",
    cost_minor: 550,
    currency: "USD",
    production_days_min: 2,
    production_days_max: 4,
    ship_from_country: "US",
    destination_countries: ["US"],
    priority: 1,
    active: true,
    supplier_active: true,
    placeholder: false,
  },
]

describe("Admin Catalog Engine & Storage Print Art", () => {
  it("validates design inputs and blocks >70 char titles or blocked terms", () => {
    const tooLong = validateAdminDesignInput(
      {
        title: "A".repeat(71),
        pitch: "Nice mug",
        templates: ["mug"],
        art_image_paths: ["/static/mockup.jpg"],
      },
      TEMPLATES_MAP,
      ["disney"]
    )
    expect(tooLong.ok).toBe(false)

    const blocked = validateAdminDesignInput(
      {
        title: "Disney Castle Mug",
        pitch: "Magic mug",
        templates: ["mug"],
        art_image_paths: ["/static/mockup.jpg"],
      },
      TEMPLATES_MAP,
      ["disney"]
    )
    expect(blocked.ok).toBe(false)

    const valid = validateAdminDesignInput(
      {
        title: "Mountain Morning Mug",
        pitch: "Custom mountain mug",
        templates: ["mug"],
        art_image_paths: ["/static/mockup.jpg"],
        print_art: { mug: "storage:print_123.png" },
        price_override: 18.95,
        overrides: {
          stage: {
            image: "/static/mockup.jpg",
            ratio: 1,
            area: { x: 0, y: 0, w: 100, h: 100 },
            print_box: { x: 15, y: 15, w: 70, h: 70 },
          },
        },
      },
      TEMPLATES_MAP,
      ["disney"]
    )
    expect(valid.ok).toBe(true)
  })

  it("blocks publishing when mockup or 300 DPI print_art is missing", () => {
    const missingArt = evaluateDesignPublishability(
      { art_image_paths: ["/static/m.jpg"], print_art: null, print_mode: "art-and-text" },
      [SAMPLE_TEMPLATE],
      SUPPLY_SOURCES,
      PRICING_MAP
    )
    expect(missingArt.publishable).toBe(false)
    expect(missingArt.blockers.some((b) => b.includes("Missing 300 DPI PNG"))).toBe(true)

    const complete = evaluateDesignPublishability(
      {
        art_image_paths: ["/static/m.jpg"],
        print_art: { mug: "storage:print_123.png" },
        print_mode: "art-and-text",
      },
      [SAMPLE_TEMPLATE],
      SUPPLY_SOURCES,
      PRICING_MAP
    )
    expect(complete.publishable).toBe(true)
    expect(complete.blockers).toEqual([])
  })

  it("parses CSV and JSON bulk imports and auto-matches staged PNGs", () => {
    const csv = [
      "uid,title,pitch,templates,price,print_mode,recipient,mockup_urls",
      "camp-mug,Campfire Mug,Great outdoor mug,mug,19.95,art-and-text,him,/static/camp.jpg",
      "bad-row,Disney Mug,Blocked,mug,19.95,art-and-text,him,/static/bad.jpg",
    ].join("\n")

    const res = parseBulkCatalogPayload({
      format: "csv",
      content: csv,
      templatesByHandle: TEMPLATES_MAP,
      blockedTerms: ["disney"],
      printArtByKey: { "camp-mug__mug": "storage:camp_print.png" },
    })

    expect(res.total).toBe(2)
    expect(res.valid_count).toBe(1)
    expect(res.error_count).toBe(1)
    expect(res.rows[0].normalized?.print_art).toEqual({ mug: "storage:camp_print.png" })
    expect(res.rows[1].ok).toBe(false)
  })

  it("normalizes catalog image URLs for repo, static, and remote paths", () => {
    expect(normalizeCatalogImageUrl("img/a.jpg")).toBe("/img/a.jpg")
    expect(normalizeCatalogImageUrl("/static/b.png")).toBe("/static/b.png")
    expect(normalizeCatalogImageUrl("https://cdn.example.com/c.webp")).toBe(
      "https://cdn.example.com/c.webp"
    )
  })

  it("loads and validates storage:<key> print_art PNGs via Modules.FILE and rejects traversal", async () => {
    const validPng = await sharp({
      create: {
        width: 850,
        height: 350,
        channels: 4,
        background: { r: 10, g: 20, b: 30, alpha: 0.5 },
      },
    })
      .png()
      .toBuffer()

    const container = {
      resolve(key: string) {
        if (key === Modules.FILE) {
          return {
            async getAsBuffer(storageKey: string) {
              if (storageKey === "catalog-print-1.png") return validPng
              throw new Error("not found")
            },
          }
        }
        throw new Error(`Unexpected resolve: ${key}`)
      },
    }

    const loaded = await loadValidatedPrintArtFromStorage(
      container,
      "storage:catalog-print-1.png",
      850,
      350
    )
    expect(loaded.equals(validPng)).toBe(true)

    await expect(
      loadValidatedPrintArtFromStorage(container, "storage:../etc/passwd", 850, 350)
    ).rejects.toThrow(/Invalid storage print_art key/)
  })

  it("loads official storefront facets from data/facets.json", () => {
    const facets = loadCatalogFacets()
    expect(facets.recipient.length).toBeGreaterThan(0)
    expect(facets.occasion.length).toBeGreaterThan(0)
    expect(facets.interest.length).toBeGreaterThan(0)
    expect(facets.style.length).toBeGreaterThan(0)
  })
})
