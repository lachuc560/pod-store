import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { auditCatalogMargins } from "../check-margins.mjs"

function setupFixture({ basePrice, cost, threshold = 75 }) {
  const dir = mkdtempSync(join(tmpdir(), "pod-margin-"))
  mkdirSync(join(dir, "templates"), { recursive: true })
  mkdirSync(join(dir, "suppliers", "sources"), { recursive: true })

  writeFileSync(
    join(dir, "templates", "mug.json"),
    JSON.stringify({
      handle: "mug",
      version: 1,
      name: "Mug",
      product_type: "mug",
      category_path: "drinkware/mug",
      option_axes: [{ name: "Size", values: ["11 oz"] }],
      pricing: { currency: "USD", base_price: basePrice },
    })
  )
  writeFileSync(
    join(dir, "pricing.json"),
    JSON.stringify({
      currency: "USD",
      quantityBreaks: {
        mug: {
          tiers: [{ minQty: 4, percentOff: 15 }],
        },
      },
    })
  )
  writeFileSync(
    join(dir, "shipping.json"),
    JSON.stringify({
      free_shipping_threshold: { amount: threshold, currency: "USD" },
      rates: { US: { standard: 5.95 } },
    })
  )
  writeFileSync(
    join(dir, "suppliers", "suppliers.json"),
    JSON.stringify([{ code: "merchize", active: true }])
  )
  writeFileSync(
    join(dir, "suppliers", "sources", "merchize.csv"),
    [
      "template,option_values,supplier_sku,cost,currency,production_min,production_max,ship_from,destinations,priority,active",
      `mug,Size=11 oz,MUG-11,${cost},USD,2,4,US,US,1,true`,
    ].join("\n")
  )
  return dir
}

test("auditCatalogMargins passes when every tier remains profitable", () => {
  const dir = setupFixture({ basePrice: 19.95, cost: "5.50" })
  try {
    const res = auditCatalogMargins(dir, { promoPct: 10 })
    assert.equal(res.totalScenarios, 2)
    assert.equal(res.negativeCount, 0)
    assert.equal(res.missingSupplyCount, 0)
    assert.ok(res.worstScenario.marginUsd > 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("auditCatalogMargins flags negative margin under stacked discounts and freeship subsidy", () => {
  const dir = setupFixture({ basePrice: 12.0, cost: "9.00", threshold: 30 })
  try {
    const res = auditCatalogMargins(dir, { promoPct: 10 })
    assert.equal(res.totalScenarios, 2)
    assert.equal(res.negativeCount, 1)
    assert.ok(res.worstScenario.marginUsd < 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
