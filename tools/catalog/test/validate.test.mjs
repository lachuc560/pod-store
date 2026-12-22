import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import {
  buildProductHandle,
  buildVariantSku,
  parseStrictDecimalToMinor,
  resolvePersonaliserConfig,
} from "../lib.mjs"
import { validateCatalog } from "../validate.mjs"

const __dirname = dirname(fileURLToPath(import.meta.url))
const REAL_DATA_DIR = resolve(__dirname, "../../../data")
const IMPORT_SCRIPT = resolve(__dirname, "../import.mjs")

function withTempDataCopy(fn) {
  const dir = mkdtempSync(join(tmpdir(), "pod-catalog-test-"))
  cpSync(REAL_DATA_DIR, dir, { recursive: true })
  try {
    return fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe("catalog validator", () => {
  it("accepts the repository data/ catalog", () => {
    const res = validateCatalog(REAL_DATA_DIR)
    assert.equal(res.ok, true, `Unexpected validation errors:\n${res.errors.join("\n")}`)
    assert.ok(res.stats.readyProducts >= 37)
    assert.ok(res.stats.draftProducts >= 24)
  })

  it("rejects schema errors in categories.json", () => {
    withTempDataCopy((dir) => {
      writeFileSync(join(dir, "categories.json"), JSON.stringify({ groups: [] }))
      const res = validateCatalog(dir)
      assert.equal(res.ok, false)
      assert.ok(res.errors.some((e) => e.includes("exactly 3 top groups")))
    })
  })

  it("rejects a design title exceeding 70 characters", () => {
    withTempDataCopy((dir) => {
      const p = join(dir, "designs/keepsake.json")
      const designs = JSON.parse(readFileSync(p, "utf8"))
      designs[0].title = "A".repeat(71)
      writeFileSync(p, JSON.stringify(designs, null, 2))
      const res = validateCatalog(dir)
      assert.equal(res.ok, false)
      assert.ok(res.errors.some((e) => e.includes("exceeds maximum 70 characters")))
    })
  })

  it("rejects a disallowed facet value", () => {
    withTempDataCopy((dir) => {
      const p = join(dir, "designs/keepsake.json")
      const designs = JSON.parse(readFileSync(p, "utf8"))
      designs[0].tags.recipient.push("not-a-real-facet")
      writeFileSync(p, JSON.stringify(designs, null, 2))
      const res = validateCatalog(dir)
      assert.equal(res.ok, false)
      assert.ok(res.errors.some((e) => e.includes('disallowed value "not-a-real-facet"')))
    })
  })

  it("rejects a blocked brand term as a whole word (case-insensitive)", () => {
    withTempDataCopy((dir) => {
      const p = join(dir, "designs/keepsake.json")
      const designs = JSON.parse(readFileSync(p, "utf8"))
      designs[0].title = "Custom nike Family Wreath Ornament"
      writeFileSync(p, JSON.stringify(designs, null, 2))
      const res = validateCatalog(dir)
      assert.equal(res.ok, false)
      assert.ok(res.errors.some((e) => e.includes("blocked term") && e.toLowerCase().includes("nike")))
    })
  })

  it("does not trigger blocked term on partial substring inside another word", () => {
    withTempDataCopy((dir) => {
      const p = join(dir, "designs/keepsake.json")
      const designs = JSON.parse(readFileSync(p, "utf8"))
      designs[0].title = "Thornton Family Name Ceramic Ornament"
      writeFileSync(p, JSON.stringify(designs, null, 2))
      const res = validateCatalog(dir)
      assert.equal(res.ok, true, `Unexpected errors: ${res.errors.join("\n")}`)
    })
  })

  it("rejects a design referencing an unknown template", () => {
    withTempDataCopy((dir) => {
      const p = join(dir, "designs/apparel.json")
      const designs = JSON.parse(readFileSync(p, "utf8"))
      designs[0].templates = ["nonexistent-template"]
      writeFileSync(p, JSON.stringify(designs, null, 2))
      const res = validateCatalog(dir)
      assert.equal(res.ok, false)
      assert.ok(res.errors.some((e) => e.includes('unknown template "nonexistent-template"')))
    })
  })

  it("rejects a design with a missing art image file", () => {
    withTempDataCopy((dir) => {
      const p = join(dir, "designs/keepsake.json")
      const designs = JSON.parse(readFileSync(p, "utf8"))
      designs[0].art_image_paths.push("img/does-not-exist.jpg")
      writeFileSync(p, JSON.stringify(designs, null, 2))
      const res = validateCatalog(dir)
      assert.equal(res.ok, false)
      assert.ok(res.errors.some((e) => e.includes('missing image "img/does-not-exist.jpg"')))
    })
  })

  it("rejects when a sellable variant has no active supply source", () => {
    withTempDataCopy((dir) => {
      for (const csv of ["sample-us.csv", "merchize.csv"]) {
        const p = join(dir, "suppliers/sources", csv)
        const lines = readFileSync(p, "utf8")
          .split("\n")
          .filter((line) => !line.startsWith("ornament,Size=3 in,"))
        writeFileSync(p, lines.join("\n"))
      }
      const res = validateCatalog(dir)
      assert.equal(res.ok, false)
      assert.ok(res.errors.some((e) => e.includes("ornament") && e.includes("no active supply source")))
    })
  })

  it("rejects a supplier source CSV for an unknown supplier and names file, row, column", () => {
    withTempDataCopy((dir) => {
      const csvPath = join(dir, "suppliers/sources/mystery-printer.csv")
      writeFileSync(
        csvPath,
        [
          "template,option_values,supplier_sku,cost,currency,production_min,production_max,ship_from,destinations,priority,active,placeholder",
          "mug,Size=11 oz,MP-MUG-11,6.00,USD,2,4,US,US,1,true,true",
        ].join("\n") + "\n"
      )
      const res = validateCatalog(dir)
      assert.equal(res.ok, false)
      assert.ok(
        res.errors.some(
          (e) =>
            e.includes("suppliers/sources/mystery-printer.csv") &&
            e.includes("row 1") &&
            e.includes("column supplier")
        )
      )
    })
  })

  it("rejects a supplier source row naming an unknown template variant with file, row, column", () => {
    withTempDataCopy((dir) => {
      const p = join(dir, "suppliers/sources/sample-us.csv")
      const content = readFileSync(p, "utf8")
      writeFileSync(
        p,
        content + "mug,Size=99 oz,SUS-MUG-99,9.00,USD,2,4,US,US,1,true,true\n"
      )
      const res = validateCatalog(dir)
      assert.equal(res.ok, false)
      assert.ok(
        res.errors.some(
          (e) =>
            e.includes("suppliers/sources/sample-us.csv") &&
            /row \d+/.test(e) &&
            e.includes("column option_values")
        )
      )
    })
  })

  it("rejects a template carrying forbidden supplier data", () => {
    withTempDataCopy((dir) => {
      const p = join(dir, "templates/mug.json")
      const tpl = JSON.parse(readFileSync(p, "utf8"))
      tpl.supplier_sku = "BAD-SKU"
      writeFileSync(p, JSON.stringify(tpl, null, 2))
      const res = validateCatalog(dir)
      assert.equal(res.ok, false)
      assert.ok(res.errors.some((e) => e.includes('must not carry supplier field "supplier_sku"')))
    })
  })

  // --- T02-fixes tests ---

  it("T02-1: builds product handle from template handle and rejects colliding handles", () => {
    assert.equal(buildProductHandle("garden", "mug-ceramic"), "garden-mug-ceramic")
    withTempDataCopy((dir) => {
      // Create template "a-b" with product_type mug so design "x" + "a-b" collides with design "x-a" + "b"
      const mugTpl = JSON.parse(readFileSync(join(dir, "templates/mug.json"), "utf8"))
      const tplB = { ...mugTpl, handle: "b" }
      const tplAB = { ...mugTpl, handle: "a-b" }
      writeFileSync(join(dir, "templates/b.json"), JSON.stringify(tplB, null, 2))
      writeFileSync(join(dir, "templates/a-b.json"), JSON.stringify(tplAB, null, 2))
      const csvPath = join(dir, "suppliers/sources/sample-us.csv")
      writeFileSync(
        csvPath,
        readFileSync(csvPath, "utf8") +
          "b,Size=11 oz,SUS-B-11,6.00,USD,2,4,US,US,1,true,true\n" +
          "b,Size=15 oz,SUS-B-15,7.00,USD,2,4,US,US,1,true,true\n" +
          "a-b,Size=11 oz,SUS-AB-11,6.00,USD,2,4,US,US,1,true,true\n" +
          "a-b,Size=15 oz,SUS-AB-15,7.00,USD,2,4,US,US,1,true,true\n"
      )
      const p = join(dir, "designs/decor.json")
      const designs = JSON.parse(readFileSync(p, "utf8"))
      designs.push(
        {
          ...designs[0],
          uid: "x",
          templates: ["a-b"],
        },
        {
          ...designs[0],
          uid: "x-a",
          templates: ["b"],
        }
      )
      writeFileSync(p, JSON.stringify(designs, null, 2))
      const res = validateCatalog(dir)
      assert.equal(res.ok, false)
      assert.ok(res.errors.some((e) => e.includes('duplicate product handle "x-a-b"')))
    })
  })

  it("T02-2: builds full untruncated variant SKUs in declared axis order and rejects duplicate SKUs", () => {
    const axes = [
      { name: "Size", values: ["S"] },
      { name: "Colour", values: ["Forest Green Heather"] },
    ]
    const sku = buildVariantSku("garden", "tshirt", axes, {
      Colour: "Forest Green Heather",
      Size: "S",
    })
    assert.equal(sku, "POD-GARDEN-TSHIRT-S-FOREST-GREEN-HEATHER")
    assert.ok(!sku.includes("FORESTGR"))

    withTempDataCopy((dir) => {
      // Two option values in same template that slugify identically ("Heather Grey" vs "Heather-Grey") produce duplicate SKUs
      const p = join(dir, "templates/mug.json")
      const tpl = JSON.parse(readFileSync(p, "utf8"))
      tpl.option_axes = [{ name: "Size", values: ["11 oz", "11-oz"] }]
      writeFileSync(p, JSON.stringify(tpl, null, 2))
      const res = validateCatalog(dir)
      assert.equal(res.ok, false)
      assert.ok(res.errors.some((e) => e.includes("duplicate variant SKU")))
    })
  })

  it("T02-3: rejects pipe/equals/duplicate axes, handle!=filename, and >200 variants", () => {
    withTempDataCopy((dir) => {
      const p = join(dir, "templates/mug.json")
      const tpl = JSON.parse(readFileSync(p, "utf8"))
      tpl.handle = "wrong-handle"
      tpl.option_axes = [
        { name: "Size=Bad", values: ["11|oz", "11|oz"] },
        { name: "Size=Bad", values: ["15 oz"] },
      ]
      writeFileSync(p, JSON.stringify(tpl, null, 2))
      const res = validateCatalog(dir)
      assert.equal(res.ok, false)
      assert.ok(res.errors.some((e) => e.includes('must match file name "mug"')))
      assert.ok(res.errors.some((e) => e.includes('must not contain "|" or "="')))
      assert.ok(res.errors.some((e) => e.includes("duplicate option axis name")))
    })

    withTempDataCopy((dir) => {
      const p = join(dir, "templates/mug.json")
      const tpl = JSON.parse(readFileSync(p, "utf8"))
      tpl.option_axes = [
        { name: "AxisA", values: Array.from({ length: 15 }, (_, i) => `A${i}`) },
        { name: "AxisB", values: Array.from({ length: 15 }, (_, i) => `B${i}`) },
      ]
      writeFileSync(p, JSON.stringify(tpl, null, 2))
      const res = validateCatalog(dir)
      assert.equal(res.ok, false)
      assert.ok(res.errors.some((e) => e.includes("exceeding maximum 200")))
    })
  })

  it("T02-4: allows same supplier/variant from different ship_from countries and rejects duplicate 4-tuple", () => {
    withTempDataCopy((dir) => {
      // merchize ships from VN and US; adding a VN row alongside the US row for mug 11 oz must be valid!
      const p = join(dir, "suppliers/sources/merchize.csv")
      const base = readFileSync(p, "utf8")
      writeFileSync(p, base + "mug,Size=11 oz,MZ-MUG-11-VN,7.20,USD,2,4,VN,US|CA,2,true,true\n")
      const okRes = validateCatalog(dir)
      assert.equal(okRes.ok, true, `Unexpected errors:\n${okRes.errors.join("\n")}`)

      // Adding a SECOND VN row for mug 11 oz must fail!
      writeFileSync(
        p,
        base +
          "mug,Size=11 oz,MZ-MUG-11-VN,7.20,USD,2,4,VN,US|CA,2,true,true\n" +
          "mug,Size=11 oz,MZ-MUG-11-VN2,7.50,USD,2,4,VN,US|CA,3,true,true\n"
      )
      const dupRes = validateCatalog(dir)
      assert.equal(dupRes.ok, false)
      assert.ok(dupRes.errors.some((e) => e.includes("duplicate row for")))
    })
  })

  it("T02-5: parses decimal cost strictly to integer minor units and rejects exponent/hex/>2 decimals", () => {
    assert.deepEqual(parseStrictDecimalToMinor("15.80"), { ok: true, value: 1580 })
    assert.deepEqual(parseStrictDecimalToMinor("7"), { ok: true, value: 700 })
    assert.equal(parseStrictDecimalToMinor("1e2").ok, false)
    assert.equal(parseStrictDecimalToMinor("0x10").ok, false)
    assert.equal(parseStrictDecimalToMinor("7.123").ok, false)
    assert.equal(parseStrictDecimalToMinor("0").ok, false)

    withTempDataCopy((dir) => {
      const p = join(dir, "suppliers/sources/sample-us.csv")
      const content = readFileSync(p, "utf8").replace("15.80", "1.58e1")
      writeFileSync(p, content)
      const res = validateCatalog(dir)
      assert.equal(res.ok, false)
      assert.ok(res.errors.some((e) => e.includes("column cost")))
    })
  })

  it("T02-10: fails --strict when sellable variants depend on placeholder sources", () => {
    withTempDataCopy((dir) => {
      // The real supplier now wins every variant, so mark its rows as samples to test the rule.
      const p = join(dir, "suppliers/sources/merchize.csv")
      writeFileSync(p, readFileSync(p, "utf8").replaceAll(",false\n", ",true\n"))
      const strictRes = validateCatalog(dir, { strict: true })
      assert.equal(strictRes.ok, false)
      assert.ok(strictRes.errors.some((e) => e.includes("depends on placeholder supply source")))
    })

    withTempDataCopy((dir) => {
      for (const f of ["sample-us.csv", "merchize.csv"]) {
        const p = join(dir, "suppliers/sources", f)
        writeFileSync(p, readFileSync(p, "utf8").replaceAll(",true\n", ",false\n"))
      }
      // Also set keepsake designs to text-only in this isolated test so only placeholder sources are tested
      const kp = join(dir, "designs/keepsake.json")
      const kDesigns = JSON.parse(readFileSync(kp, "utf8"))
      for (const d of kDesigns) d.print_mode = "text-only"
      writeFileSync(kp, JSON.stringify(kDesigns, null, 2))
      const cleanStrict = validateCatalog(dir, { strict: true })
      assert.equal(cleanStrict.ok, true, `Unexpected errors:\n${cleanStrict.errors.join("\n")}`)
    })
  })

  it("sample suppliers never win a sellable variant from a real one", () => {
    const res = validateCatalog(REAL_DATA_DIR, { strict: true })
    assert.deepEqual(res.errors.filter((e) => e.includes("depends on placeholder supply source")), [])
  })

  it("rejects malformed workshopClosures", () => {
    withTempDataCopy((dir) => {
      const p = join(dir, "site.json")
      const site = JSON.parse(readFileSync(p, "utf8"))
      site.workshopClosures = { VN: ["04/02/2027"] }
      writeFileSync(p, JSON.stringify(site))
      assert.ok(validateCatalog(dir).errors.some((e) => e.includes("workshopClosures.VN")))
    })
  })

  it("T02-11: fails when price <= US source cost, warns on differing currency, and fails when compare_at_price <= price", () => {
    withTempDataCopy((dir) => {
      const p = join(dir, "designs/keepsake.json")
      const designs = JSON.parse(readFileSync(p, "utf8"))
      designs[0].price = 2.0 // below ornament US cost
      designs[0].compare_at_price = 1.5 // not above price
      writeFileSync(p, JSON.stringify(designs, null, 2))
      const res = validateCatalog(dir)
      assert.equal(res.ok, false)
      assert.ok(res.errors.some((e) => e.includes("must be strictly above selected US source cost")))
      assert.ok(res.errors.some((e) => e.includes("compare_at_price")))
    })

    // Different currency -> skip with warning
    withTempDataCopy((dir) => {
      for (const f of ["sample-us.csv", "merchize.csv"]) {
        const p = join(dir, "suppliers/sources", f)
        const updated = readFileSync(p, "utf8").replace(
          /^ornament,Size=3 in,([^,]+),([^,]+),USD,/m,
          "ornament,Size=3 in,$1,$2,EUR,"
        )
        writeFileSync(p, updated)
      }
      const res = validateCatalog(dir)
      assert.equal(res.ok, true, `Unexpected errors:\n${res.errors.join("\n")}`)
      assert.ok(res.warnings.some((w) => w.includes("differs from source currency (EUR)")))
    })
  })

  it("T02-16: import.mjs runs validateCatalog before any write and fails on invalid data", () => {
    withTempDataCopy((dir) => {
      writeFileSync(join(dir, "categories.json"), JSON.stringify({ groups: [] }))
      const proc = spawnSync(process.execPath, [IMPORT_SCRIPT, "--data-dir", dir], {
        encoding: "utf8",
      })
      assert.notEqual(proc.status, 0)
      assert.ok(proc.stderr.includes("CATALOG VALIDATION FAILED"))
    })
  })

  it("T02-18: applies overrides.byTemplate.<handle> on top of shared overrides", () => {
    const base = {
      title: "Base",
      stage: { image: "img/mug-white-blank.jpg", ratio: 1 },
      fields: [{ id: "headline", type: "text", label: "Headline", max: 20 }],
    }
    const overrides = {
      title: "Shared",
      fields: { headline: { max: 16 } },
      byTemplate: {
        mug: { title: "Mug Title", fields: { headline: { label: "Mug Name" } } },
      },
    }
    const resolvedMug = resolvePersonaliserConfig(base, overrides, "mug")
    assert.equal(resolvedMug.title, "Mug Title")
    assert.equal(resolvedMug.fields[0].max, 16)
    assert.equal(resolvedMug.fields[0].label, "Mug Name")

    const resolvedOther = resolvePersonaliserConfig(base, overrides, "sign")
    assert.equal(resolvedOther.title, "Shared")
    assert.equal(resolvedOther.fields[0].label, "Headline")
  })

  it("T02-19: rejects invalid resolved personaliser config (unknown field type, duplicate ids, out-of-range numbers, escaping image path)", () => {
    withTempDataCopy((dir) => {
      const p = join(dir, "designs/keepsake.json")
      const designs = JSON.parse(readFileSync(p, "utf8"))
      designs[0].overrides = {
        ...designs[0].overrides,
        byTemplate: {
          ornament: {
            stage: { image: "../categories.json" },
            add: [
              { id: "bad1", type: "script-injection", label: "Bad" },
              { id: "name", type: "text", label: "Dup", max: 9999, layer: { x: 150, y: 50, size: 5 } },
            ],
          },
        },
      }
      writeFileSync(p, JSON.stringify(designs, null, 2))
      const res = validateCatalog(dir)
      assert.equal(res.ok, false)
      assert.ok(res.errors.some((e) => e.includes("escapes data/img")))
      assert.ok(res.errors.some((e) => e.includes('unknown field type "script-injection"')))
      assert.ok(res.errors.some((e) => e.includes('duplicate field id "name"')))
      assert.ok(res.errors.some((e) => e.includes("text max must be an integer between 1 and 500")))
      assert.ok(res.errors.some((e) => e.includes("layer.x must be between 0 and 100")))
    })
  })

  it("T02-32: rejects unknown/duplicate CSV columns, wrong row width, and unterminated quotes via csv-parse", () => {
    withTempDataCopy((dir) => {
      const p = join(dir, "suppliers/sources/sample-us.csv")
      const lines = readFileSync(p, "utf8").split("\n")
      lines[0] = lines[0] + ",extra_col"
      writeFileSync(p, lines.join("\n"))
      const res = validateCatalog(dir)
      assert.equal(res.ok, false)
      assert.ok(res.errors.some((e) => e.includes('unknown CSV column "extra_col"') || e.includes("column csv")))
    })

    withTempDataCopy((dir) => {
      const p = join(dir, "suppliers/sources/sample-us.csv")
      writeFileSync(
        p,
        readFileSync(p, "utf8") + 'mug,"Size=11 oz,SUS-BAD,6.00,USD,2,4,US,US,1,true,true\n'
      )
      const res = validateCatalog(dir)
      assert.equal(res.ok, false)
      assert.ok(res.errors.some((e) => e.includes("column csv")))
    })
  })

  it("T02-33: requires active column (true or false) in supplier CSVs", () => {
    withTempDataCopy((dir) => {
      const p = join(dir, "suppliers/sources/sample-us.csv")
      const updated = readFileSync(p, "utf8").replace(",true,true\n", ",maybe,true\n")
      writeFileSync(p, updated)
      const res = validateCatalog(dir)
      assert.equal(res.ok, false)
      assert.ok(res.errors.some((e) => e.includes("column active")))
    })
  })

  it("T02-34: enforces currency allow-list, country list, production 0..60, priority 1..99, destinations, code, and adapter_key", () => {
    withTempDataCopy((dir) => {
      const supPath = join(dir, "suppliers/suppliers.json")
      const sups = JSON.parse(readFileSync(supPath, "utf8"))
      sups[0].adapter_key = "unknown-adapter"
      writeFileSync(supPath, JSON.stringify(sups, null, 2))
      const csvPath = join(dir, "suppliers/sources/sample-us.csv")
      const badRow = "mug,Size=11 oz,SUS-BAD,6.00,JPY,2,90,US,US||US|ZZ,100,true,true\n"
      writeFileSync(csvPath, readFileSync(csvPath, "utf8") + badRow)
      const res = validateCatalog(dir)
      assert.equal(res.ok, false)
      assert.ok(res.errors.some((e) => e.includes("adapter_key")))
      assert.ok(res.errors.some((e) => e.includes("column currency")))
      assert.ok(res.errors.some((e) => e.includes("column production_max")))
      assert.ok(res.errors.some((e) => e.includes("column destinations") && e.includes("empty entry")))
      assert.ok(res.errors.some((e) => e.includes("column destinations") && e.includes("duplicate")))
      assert.ok(res.errors.some((e) => e.includes("column priority")))
    })
  })

  it("T02-35: rejects path traversal outside data/img and invalid image file signatures", () => {
    withTempDataCopy((dir) => {
      writeFileSync(join(dir, "img/fake.jpg"), "not a real jpeg file")
      const p = join(dir, "designs/keepsake.json")
      const designs = JSON.parse(readFileSync(p, "utf8"))
      designs[0].art_image_paths = ["../categories.json", "img/fake.jpg"]
      writeFileSync(p, JSON.stringify(designs, null, 2))
      const res = validateCatalog(dir)
      assert.equal(res.ok, false)
      assert.ok(res.errors.some((e) => e.includes("escapes data/img")))
      assert.ok(res.errors.some((e) => e.includes("not a valid JPEG, PNG, or WebP")))
    })
  })

  it("T02-36: rejects product_type mismatching category_path, duplicate facets/category slugs, and blocked terms in tags/sample_values", () => {
    withTempDataCopy((dir) => {
      const tplPath = join(dir, "templates/mug.json")
      const tpl = JSON.parse(readFileSync(tplPath, "utf8"))
      tpl.category_path = "Personalized gifts/Ornaments" // mismatch with mug
      writeFileSync(tplPath, JSON.stringify(tpl, null, 2))

      const facetsPath = join(dir, "facets.json")
      const facets = JSON.parse(readFileSync(facetsPath, "utf8"))
      facets.style.push("  BOTANICAL  ")
      writeFileSync(facetsPath, JSON.stringify(facets, null, 2))

      const catPath = join(dir, "categories.json")
      const cats = JSON.parse(readFileSync(catPath, "utf8"))
      cats.groups[1].types[0].slug = " MUGS " // duplicate of group 0 mug slug
      writeFileSync(catPath, JSON.stringify(cats, null, 2))

      const desPath = join(dir, "designs/keepsake.json")
      const designs = JSON.parse(readFileSync(desPath, "utf8"))
      designs[0].sample_values = { name: "Nike Family" }
      writeFileSync(desPath, JSON.stringify(designs, null, 2))

      const res = validateCatalog(dir)
      assert.equal(res.ok, false)
      assert.ok(res.errors.some((e) => e.includes("does not belong to category_path")))
      assert.ok(res.errors.some((e) => e.includes("duplicate value") && e.includes("BOTANICAL")))
      assert.ok(res.errors.some((e) => e.includes("duplicate category slug")))
      assert.ok(res.errors.some((e) => e.includes("sample_values contains blocked term")))
    })
  })

  it("T02-37: rejects a ready design with no art image", () => {
    withTempDataCopy((dir) => {
      const p = join(dir, "designs/keepsake.json")
      const designs = JSON.parse(readFileSync(p, "utf8"))
      designs[0].status = "ready"
      designs[0].art_image_paths = []
      writeFileSync(p, JSON.stringify(designs, null, 2))
      const res = validateCatalog(dir)
      assert.equal(res.ok, false)
      assert.ok(res.errors.some((e) => e.includes("ready design must have at least one art image")))
    })
  })

  it("T06: validates template font files in data/fonts/ and rejects missing or corrupt fonts", () => {
    withTempDataCopy((dir) => {
      const fontPath = join(dir, "fonts/great-vibes.ttf")
      writeFileSync(fontPath, "NOT_A_VALID_FONT_FILE_HEADER")
      const res = validateCatalog(dir)
      assert.equal(res.ok, false)
      assert.ok(res.errors.some((e) => e.includes("not a valid TTF, OTF, WOFF, or WOFF2 file")))
    })
  })

  it("T06-fixes item 2: warns with count on missing print_art in non-strict mode and fails --strict for every published art-and-text design", () => {
    const nonStrict = validateCatalog(REAL_DATA_DIR, { strict: false })
    assert.equal(nonStrict.ok, true)
    assert.ok(
      nonStrict.warnings.some((w) => w.includes("print_art_missing: 37 published art-and-text")),
      `Expected 37 missing print_art warning, got: ${nonStrict.warnings.join("; ")}`
    )

    const strict = validateCatalog(REAL_DATA_DIR, { strict: true })
    assert.equal(strict.ok, false)
    const missingPrintArtErrors = strict.errors.filter((e) => e.includes("missing print_art"))
    assert.equal(missingPrintArtErrors.length, 37)
  })

  it("T06-fixes item 16: fails catalog validation when routing.json is missing or invalid", () => {
    withTempDataCopy((dir) => {
      const rp = join(dir, "suppliers/routing.json")
      writeFileSync(rp, JSON.stringify({ version: 1, rules: [{ id: "bad", sort: ["unknown_key"] }] }))
      const res = validateCatalog(dir)
      assert.equal(res.ok, false)
      assert.ok(res.errors.some((e) => e.includes("invalid key \"unknown_key\"")))
    })
  })

  it("T10 item 7: warns when a home topic in site.json has no matching ready products", () => {
    withTempDataCopy((dir) => {
      const sitePath = join(dir, "site.json")
      const site = JSON.parse(readFileSync(sitePath, "utf8"))
      site.topics.push({
        slug: "empty-topic-xyz",
        label: "Empty Topic",
        href: "/explore/empty-topic-xyz",
        image: "/img/garden-sales.jpg",
        imageAlt: "Placeholder",
      })
      writeFileSync(sitePath, JSON.stringify(site, null, 2))
      const res = validateCatalog(dir)
      assert.equal(res.ok, true)
      assert.ok(
        res.warnings.some((w) => w.includes('site.json topic "empty-topic-xyz" has no matching ready products')),
        `Expected empty topic warning, got: ${res.warnings.join("; ")}`
      )
    })
  })

  it("T11 item 13: fails catalog validation when a quantity break drops unit price at or below supplier cost", () => {
    withTempDataCopy((dir) => {
      const pricingPath = join(dir, "pricing.json")
      const pricing = JSON.parse(readFileSync(pricingPath, "utf8"))
      pricing.quantityBreaks.ornament.tiers.push({ minQty: 10, percentOff: 75 })
      writeFileSync(pricingPath, JSON.stringify(pricing, null, 2))
      const res = validateCatalog(dir)
      assert.equal(res.ok, false)
      assert.ok(
        res.errors.some((e) => e.includes("at or below selected US supplier cost")),
        `Expected quantity break cost-floor error, got: ${res.errors.join("; ")}`
      )
    })
  })
})
