import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { computeConfigFingerprint, type PersonaliserConfig } from "@pod-store/personalizer"
import { afterEach, describe, expect, it } from "vitest"
import { validateAndSnapshotPersonalisation } from "../../workflows/hooks/validate-personalisation"
import { resolvePersonaliserConfig } from "../personalizer-config"
import {
  clearPricingCache,
  computeDiscountedUnitPrice,
  computeQuantityBreakQuote,
  planCartQuantityBreakUpdates,
} from "../quantity-breaks"

describe("quantity-breaks server pricing", () => {
  afterEach(() => {
    clearPricingCache()
  })

  it("computes tiered quantity breaks from data/pricing.json", () => {
    const q1 = computeQuantityBreakQuote("mug", 19.95, 1)
    expect(q1.percent_off).toBe(0)
    expect(q1.unit_price).toBe(19.95)

    const q2 = computeQuantityBreakQuote("mug", 19.95, 2)
    expect(q2.min_qty_applied).toBe(2)
    expect(q2.percent_off).toBe(5)
    expect(q2.unit_price).toBe(computeDiscountedUnitPrice(19.95, 5))

    const q4 = computeQuantityBreakQuote("mug", 19.95, 5)
    expect(q4.min_qty_applied).toBe(4)
    expect(q4.percent_off).toBe(15)
    expect(q4.unit_price).toBe(computeDiscountedUnitPrice(19.95, 15))
  })

  it("combines group-order and personalized lines of the same product_id and overrides tampered client unit prices", () => {
    const updates = planCartQuantityBreakUpdates([
      {
        id: "li_1",
        product_id: "prod_tee",
        variant_id: "var_m",
        product_type: "tshirt",
        quantity: 2,
        base_unit_price: 24.95,
        current_unit_price: 0.01, // Tampered price! Server MUST ignore and recompute
        metadata: { _template: "tshirt@1", _data: { headline: "Team A" } },
      },
      {
        id: "li_2",
        product_id: "prod_tee",
        variant_id: "var_l",
        product_type: "tshirt",
        quantity: 2,
        base_unit_price: 24.95,
        current_unit_price: 24.95,
        metadata: { _template: "tshirt@1", _data: { headline: "Team B" } },
      },
    ])

    // Combined quantity is 4 -> 4+ tier (15% off $24.95 = $21.21)
    expect(updates).toHaveLength(2)
    expect(updates[0].unit_price).toBe(21.21)
    expect(updates[0].compare_at_unit_price).toBe(24.95)
    expect(updates[0].is_custom_price).toBe(true)
    expect(updates[1].unit_price).toBe(21.21)
    expect((updates[0].metadata._qty_break as { group_quantity: number }).group_quantity).toBe(4)
  })

  it("reverts unit price back to base price when quantity drops below break threshold", () => {
    const updates = planCartQuantityBreakUpdates([
      {
        id: "li_1",
        product_id: "prod_orn",
        variant_id: "var_3in",
        product_type: "ornament",
        quantity: 1,
        base_unit_price: 12.95,
        current_unit_price: 11.66,
        metadata: { _qty_break: { min_qty: 3, percent_off: 10 } },
      },
    ])

    expect(updates).toHaveLength(1)
    expect(updates[0].unit_price).toBe(12.95)
    expect(updates[0].is_custom_price).toBe(false)
    expect(updates[0].compare_at_unit_price).toBeNull()
    expect(updates[0].metadata._qty_break).toBeUndefined()
  })

  it("handles missing pricing.json gracefully with zero discount", () => {
    const tmp = mkdtempSync(join(tmpdir(), "pod-pricing-empty-"))
    try {
      const q = computeQuantityBreakQuote("mug", 19.95, 4, tmp)
      expect(q.percent_off).toBe(0)
      expect(q.unit_price).toBe(19.95)
      expect(q.tiers).toEqual([])
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("reads custom pricing.json from provided dataDir", () => {
    const tmp = mkdtempSync(join(tmpdir(), "pod-pricing-custom-"))
    try {
      writeFileSync(
        join(tmp, "pricing.json"),
        JSON.stringify({
          placeholder: true,
          quantityBreaks: {
            mug: { tiers: [{ minQty: 2, percentOff: 10 }] },
          },
        })
      )
      const q = computeQuantityBreakQuote("mug", 20.0, 2, tmp)
      expect(q.unit_price).toBe(18.0)
      expect(q.percent_off).toBe(10)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("refuses client-supplied _qty_break on add or edit while accepting server-verified _qty_break at completion", async () => {
    const mugConfig: PersonaliserConfig = {
      title: "Mug",
      version: 1,
      fields: [{ id: "headline", type: "text", label: "Name", required: true, max: 24 }],
    }
    const resolvedCfg = resolvePersonaliserConfig(mugConfig, null, "mug", 1)!
    const fingerprint = computeConfigFingerprint(resolvedCfg)

    const makeContainer = (personalised: boolean) => ({
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.QUERY) {
          return {
            async graph() {
              return {
                data: [
                  {
                    id: personalised ? "variant_mug_1" : "variant_hoodie_1",
                    options: [],
                    product: {
                      id: personalised ? "prod_mug_1" : "prod_hoodie_1",
                      handle: personalised ? "test-mug" : "test-hoodie",
                      pod_template: personalised
                        ? {
                            id: "tpl_mug",
                            handle: "mug",
                            version: 1,
                            print_area: null,
                            personaliser_config: mugConfig,
                          }
                        : {
                            id: "tpl_hoodie",
                            handle: "hoodie",
                            version: 1,
                            print_area: null,
                            personaliser_config: { title: "Hoodie", version: 1, fields: [] },
                          },
                      pod_design: {
                        id: "des_1",
                        uid: "des_uid_1",
                        overrides: null,
                        print_art: null,
                        print_mode: "art-and-text",
                      },
                    },
                  },
                ],
              }
            },
          }
        }
        throw new Error(`Not registered: ${key}`)
      },
    })

    // Client sending _qty_break when adding or editing a personalised line MUST be refused
    await expect(
      validateAndSnapshotPersonalisation(
        makeContainer(true),
        "variant_mug_1",
        {
          _template: "mug@1",
          _config: fingerprint,
          _data: { headline: "Maya" },
          _qty_break: { percent_off: 90, discounted_unit_price: 1.99 },
        },
        { allowVerifiedServerKeys: false, forceNewSnapshot: true }
      )
    ).rejects.toThrow(/Unexpected metadata key "_qty_break"/i)

    // Client sending _qty_break on a non-personalised line MUST also be refused
    await expect(
      validateAndSnapshotPersonalisation(
        makeContainer(false),
        "variant_hoodie_1",
        {
          _qty_break: { percent_off: 90, discounted_unit_price: 1.99 },
        },
        { allowVerifiedServerKeys: false }
      )
    ).rejects.toThrow(/Unexpected metadata key "_qty_break"/i)

    // Server-verified _qty_break already stored on a personalised line is accepted at completion
    const verified = await validateAndSnapshotPersonalisation(
      makeContainer(true),
      "variant_mug_1",
      {
        _template: "mug@1",
        _config: fingerprint,
        _data: { headline: "Maya" },
        _qty_break: { min_qty: 2, percent_off: 5, base_unit_price: 19.95, discounted_unit_price: 18.95 },
      },
      { allowVerifiedServerKeys: true, forceNewSnapshot: false }
    )
    expect(verified.isPersonalised).toBe(true)
  })

  it("ignores spoofed _qty_break values and always calculates price from server catalog base price", () => {
    const updates = planCartQuantityBreakUpdates([
      {
        id: "li_mug",
        product_id: "prod_mug",
        variant_id: "var_mug_11oz",
        product_type: "mug",
        quantity: 2,
        base_unit_price: 19.95,
        current_unit_price: 1.0,
        metadata: {
          _template: "mug@1",
          _qty_break: {
            min_qty: 2,
            percent_off: 95,
            base_unit_price: 19.95,
            discounted_unit_price: 1.0,
            group_quantity: 99,
          },
        },
      },
    ])

    expect(updates).toHaveLength(1)
    // Real server price for 2 mugs is 5% off $19.95 = $18.95, never $1.00
    expect(updates[0].unit_price).toBe(computeDiscountedUnitPrice(19.95, 5))
    expect(updates[0].compare_at_unit_price).toBe(19.95)
    expect((updates[0].metadata._qty_break as { percent_off: number }).percent_off).toBe(5)
    expect((updates[0].metadata._qty_break as { discounted_unit_price: number }).discounted_unit_price).toBe(
      computeDiscountedUnitPrice(19.95, 5)
    )
  })
})
