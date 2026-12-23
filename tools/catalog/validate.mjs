import { existsSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  ALLOWED_ADAPTER_KEYS,
  ALLOWED_CURRENCIES,
  ALLOWED_PRINT_MODES,
  ALLOWED_SUPPLIER_MODES,
  buildProductHandle,
  buildVariantKey,
  buildVariantSku,
  computeVariantPrice,
  countTemplateVariants,
  expandTemplateVariants,
  findBlockedTerms,
  FORBIDDEN_TEMPLATE_SUPPLIER_KEYS,
  loadBlockedTerms,
  MAX_TEMPLATE_VARIANTS,
  parseCsvFile,
  parseOptionValuesString,
  parseStrictDecimalToMinor,
  REQUIRED_SOURCE_COLUMNS,
  resolvePersonaliserConfig,
  selectSupplySourceFromList,
  slugify,
  validateImageFile,
  validatePersonaliserConfig,
  validatePrintArtFile,
  validateRoutingConfigFile,
} from "./lib.mjs"
import { printArtKeysFor, resolvePrintArtSpec } from "../../packages/personalizer/dist/esm/index.js"

const __dirname = dirname(fileURLToPath(import.meta.url))
const DEFAULT_DATA_DIR = resolve(__dirname, "../../data")

function readJson(filePath, errors) {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"))
  } catch (err) {
    errors.push(`${filePath}: invalid JSON (${err instanceof Error ? err.message : String(err)})`)
    return null
  }
}

function normalizeUniqKey(val) {
  return String(val).trim().toLowerCase().replace(/\s+/g, " ")
}

function collectStrings(value, out) {
  if (typeof value === "string") {
    if (value.trim()) out.push(value)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out)
    return
  }
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) collectStrings(v, out)
  }
}

export function validateCatalog(dataDir = DEFAULT_DATA_DIR, options = {}) {
  const strict = Boolean(options.strict)
  const errors = []
  const warnings = []
  const stats = {
    groups: 0,
    productTypes: 0,
    templates: 0,
    suppliers: 0,
    supplySources: 0,
    designs: 0,
    readyProducts: 0,
    draftProducts: 0,
  }

  // 0. site.json (shop countries & topics)
  const sitePath = join(dataDir, "site.json")
  const siteCountries = new Set()
  let siteTopics = []
  if (!existsSync(sitePath)) {
    errors.push(`${sitePath}: missing file`)
  } else {
    const site = readJson(sitePath, errors)
    if (site) {
      if (Array.isArray(site.topics)) {
        siteTopics = site.topics
      }
      if (!Array.isArray(site.countries) || site.countries.length === 0) {
        errors.push(`${sitePath}: countries must be a non-empty array of 2-letter ISO codes`)
      } else {
        for (const c of site.countries) {
          if (typeof c !== "string" || !/^[A-Z]{2}$/.test(c)) {
            errors.push(`${sitePath}: invalid country code "${String(c)}" in countries`)
          } else {
            siteCountries.add(c)
          }
        }
      }
      if (site.nonWorkingDays !== undefined) {
        if (!Array.isArray(site.nonWorkingDays)) {
          errors.push(`${sitePath}: nonWorkingDays must be an array of YYYY-MM-DD dates`)
        } else {
          for (const d of site.nonWorkingDays) {
            if (typeof d !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d)) {
              errors.push(`${sitePath}: invalid nonWorkingDays entry "${String(d)}"`)
            }
          }
        }
      }
      for (const [country, days] of Object.entries(site.workshopClosures ?? {})) {
        const ok =
          /^[A-Z]{2}$/.test(country) &&
          Array.isArray(days) &&
          days.every((d) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d))
        if (!ok) {
          errors.push(
            `${sitePath}: workshopClosures.${country} must map a two-letter country to YYYY-MM-DD dates`
          )
        }
      }
    }
  }

  // 0b. shipping.json (cutoff hour, transit day min <= max)
  const shippingPath = join(dataDir, "shipping.json")
  if (existsSync(shippingPath)) {
    const shipping = readJson(shippingPath, errors)
    if (shipping) {
      if (
        shipping.cutoff_hour !== undefined &&
        (!Number.isInteger(shipping.cutoff_hour) || shipping.cutoff_hour < 0 || shipping.cutoff_hour > 23)
      ) {
        errors.push(`${shippingPath}: cutoff_hour must be an integer between 0 and 23`)
      }
      if (shipping.transit_days && typeof shipping.transit_days === "object") {
        for (const [from, destMap] of Object.entries(shipping.transit_days)) {
          if (!destMap || typeof destMap !== "object") continue
          for (const [dest, range] of Object.entries(destMap)) {
            if (
              !range ||
              typeof range !== "object" ||
              !Number.isInteger(range.min) ||
              !Number.isInteger(range.max) ||
              range.min < 0 ||
              range.max < 0 ||
              range.min > range.max
            ) {
              errors.push(
                `${shippingPath}: transit_days.${from}.${dest} must have integer min <= max`
              )
            }
          }
        }
      }
    }
  }

  // 1. categories.json
  const categoriesPath = join(dataDir, "categories.json")
  const knownProductTypes = new Set()
  const knownCategoryPaths = new Set()
  const categoryPathToType = new Map()
  const seenCategorySlugs = new Set()
  if (!existsSync(categoriesPath)) {
    errors.push(`${categoriesPath}: missing file`)
  } else {
    const categories = readJson(categoriesPath, errors)
    if (categories) {
      if (!Array.isArray(categories.groups) || categories.groups.length !== 3) {
        errors.push(`${categoriesPath}: must define exactly 3 top groups`)
      } else {
        stats.groups = categories.groups.length
        for (const group of categories.groups) {
          if (
            !group ||
            typeof group.name !== "string" ||
            !group.name.trim() ||
            typeof group.slug !== "string" ||
            !group.slug.trim()
          ) {
            errors.push(`${categoriesPath}: each group must have string name and slug`)
            continue
          }
          const normGroupSlug = normalizeUniqKey(group.slug)
          if (seenCategorySlugs.has(normGroupSlug)) {
            errors.push(`${categoriesPath}: duplicate category slug "${group.slug}"`)
          }
          seenCategorySlugs.add(normGroupSlug)

          if (!Array.isArray(group.types) || group.types.length === 0 || group.types.length > 8) {
            errors.push(
              `${categoriesPath}: group "${group.name}" must have between 1 and 8 product types`
            )
            continue
          }
          for (const t of group.types) {
            if (
              !t ||
              typeof t.type !== "string" ||
              !t.type.trim() ||
              typeof t.name !== "string" ||
              !t.name.trim() ||
              typeof t.slug !== "string" ||
              !t.slug.trim()
            ) {
              errors.push(`${categoriesPath}: invalid type entry in group "${group.name}"`)
              continue
            }
            const normTypeSlug = normalizeUniqKey(t.slug)
            if (seenCategorySlugs.has(normTypeSlug)) {
              errors.push(`${categoriesPath}: duplicate category slug "${t.slug}"`)
            }
            seenCategorySlugs.add(normTypeSlug)

            if (knownProductTypes.has(t.type)) {
              errors.push(`${categoriesPath}: duplicate product type "${t.type}"`)
            }
            knownProductTypes.add(t.type)
            const catPath = `${group.name}/${t.name}`
            knownCategoryPaths.add(catPath)
            categoryPathToType.set(catPath, t.type)
            stats.productTypes += 1
          }
        }
      }
    }
  }

  // 2. facets.json
  const facetsPath = join(dataDir, "facets.json")
  const allowedFacets = {
    recipient: new Set(),
    occasion: new Set(),
    interest: new Set(),
    style: new Set(),
  }
  if (!existsSync(facetsPath)) {
    errors.push(`${facetsPath}: missing file`)
  } else {
    const facets = readJson(facetsPath, errors)
    if (facets) {
      for (const facetName of ["recipient", "occasion", "interest", "style"]) {
        const vals = facets[facetName]
        if (!Array.isArray(vals) || vals.length === 0 || vals.length > 12) {
          errors.push(`${facetsPath}: facet "${facetName}" must be an array of 1 to 12 values`)
        } else {
          const seenNorm = new Set()
          for (const v of vals) {
            if (typeof v !== "string" || !v.trim()) {
              errors.push(`${facetsPath}: facet "${facetName}" contains invalid value`)
            } else {
              const norm = normalizeUniqKey(v)
              if (seenNorm.has(norm)) {
                errors.push(
                  `${facetsPath}: duplicate value "${v}" in facet "${facetName}" (ignoring case and whitespace)`
                )
              }
              seenNorm.add(norm)
              allowedFacets[facetName].add(v)
            }
          }
        }
      }
    }
  }

  // 3. blocked-terms.txt
  const blockedPath = join(dataDir, "blocked-terms.txt")
  let blockedTerms = []
  if (!existsSync(blockedPath)) {
    errors.push(`${blockedPath}: missing file`)
  } else {
    blockedTerms = loadBlockedTerms(blockedPath)
    if (blockedTerms.length < 150) {
      errors.push(`${blockedPath}: must contain at least 150 terms (found ${blockedTerms.length})`)
    }
  }

  // 4. templates/*.json
  const templatesDir = join(dataDir, "templates")
  const templatesByHandle = new Map()
  const templateVariantKeys = new Map()
  const templateVariantsByHandle = new Map()
  if (!existsSync(templatesDir)) {
    errors.push(`${templatesDir}: missing directory`)
  } else {
    const files = readdirSync(templatesDir).filter((f) => f.endsWith(".json")).sort()
    if (files.length === 0) {
      errors.push(`${templatesDir}: no template JSON files found`)
    }
    for (const file of files) {
      const fullPath = join(templatesDir, file)
      const expectedHandle = file.replace(/\.json$/, "")
      const tpl = readJson(fullPath, errors)
      if (!tpl || typeof tpl !== "object") continue

      for (const forbidden of FORBIDDEN_TEMPLATE_SUPPLIER_KEYS) {
        if (forbidden in tpl) {
          errors.push(`${fullPath}: templates must not carry supplier field "${forbidden}"`)
        }
      }

      if (typeof tpl.handle !== "string" || !tpl.handle.trim()) {
        errors.push(`${fullPath}: missing string handle`)
        continue
      }
      if (tpl.handle !== expectedHandle) {
        errors.push(
          `${fullPath}: template handle "${tpl.handle}" must match file name "${expectedHandle}"`
        )
      }
      if (templatesByHandle.has(tpl.handle)) {
        errors.push(`${fullPath}: duplicate template handle "${tpl.handle}"`)
        continue
      }
      if (typeof tpl.version !== "number" || !Number.isInteger(tpl.version) || tpl.version < 1) {
        errors.push(`${fullPath}: version must be a positive integer`)
      }
      if (typeof tpl.name !== "string" || !tpl.name.trim()) {
        errors.push(`${fullPath}: missing string name`)
      }
      if (typeof tpl.product_type !== "string" || !knownProductTypes.has(tpl.product_type)) {
        errors.push(`${fullPath}: unknown product_type "${tpl.product_type}"`)
      }
      if (typeof tpl.category_path !== "string" || !knownCategoryPaths.has(tpl.category_path)) {
        errors.push(`${fullPath}: unknown category_path "${tpl.category_path}"`)
      } else if (
        typeof tpl.product_type === "string" &&
        categoryPathToType.get(tpl.category_path) !== tpl.product_type
      ) {
        errors.push(
          `${fullPath}: product_type "${tpl.product_type}" does not belong to category_path "${tpl.category_path}"`
        )
      }
      if (!tpl.print_area || typeof tpl.print_area !== "object") {
        errors.push(`${fullPath}: missing print_area object`)
      } else {
        const sizeAxis = (tpl.option_axes || []).find((a) => a?.name === "Size")
        const sizes = tpl.print_area.sizes
        if (sizes) {
          // A size without its own paper size would silently print at the base size.
          for (const value of sizeAxis?.values || []) {
            const s = sizes[value]
            if (!s || !(s.width_in > 0) || !(s.height_in > 0)) {
              errors.push(`${fullPath}: print_area.sizes needs width_in and height_in for "${value}"`)
            }
          }
          for (const name of Object.keys(sizes)) {
            if (!sizeAxis?.values?.includes(name)) {
              errors.push(`${fullPath}: print_area.sizes has "${name}", which is not a Size option`)
            }
          }
        }
        if (tpl.print_area.shape !== undefined && !["fixed", "long-side"].includes(tpl.print_area.shape)) {
          errors.push(`${fullPath}: print_area.shape must be "fixed" or "long-side"`)
        }
      }

      const baseConfigErrors = validatePersonaliserConfig(
        tpl.personaliser_config,
        dataDir,
        fullPath
      )
      errors.push(...baseConfigErrors)

      let axesValid = true
      if (!Array.isArray(tpl.option_axes) || tpl.option_axes.length === 0) {
        errors.push(`${fullPath}: option_axes must be a non-empty array`)
        axesValid = false
      } else {
        const seenAxisNames = new Set()
        for (const axis of tpl.option_axes) {
          if (
            !axis ||
            typeof axis.name !== "string" ||
            !axis.name.trim() ||
            !Array.isArray(axis.values) ||
            axis.values.length === 0
          ) {
            errors.push(`${fullPath}: each option_axis must have name and non-empty values[]`)
            axesValid = false
            continue
          }
          if (axis.name.includes("|") || axis.name.includes("=")) {
            errors.push(`${fullPath}: option axis name "${axis.name}" must not contain "|" or "="`)
            axesValid = false
          }
          const axisKey = normalizeUniqKey(axis.name)
          if (seenAxisNames.has(axisKey)) {
            errors.push(`${fullPath}: duplicate option axis name "${axis.name}"`)
            axesValid = false
          }
          seenAxisNames.add(axisKey)

          const seenAxisValues = new Set()
          for (const val of axis.values) {
            if (typeof val !== "string" || !val.trim()) {
              errors.push(`${fullPath}: axis "${axis.name}" contains empty or non-string value`)
              axesValid = false
              continue
            }
            if (val.includes("|") || val.includes("=")) {
              errors.push(
                `${fullPath}: axis "${axis.name}" value "${val}" must not contain "|" or "="`
              )
              axesValid = false
            }
            if (!slugify(val)) {
              errors.push(
                `${fullPath}: axis "${axis.name}" value "${val}" produces an empty slug`
              )
              axesValid = false
            }
            const valKey = normalizeUniqKey(val)
            if (seenAxisValues.has(valKey)) {
              errors.push(`${fullPath}: duplicate value "${val}" in axis "${axis.name}"`)
              axesValid = false
            }
            seenAxisValues.add(valKey)
          }
        }
      }

      if (
        !tpl.pricing ||
        typeof tpl.pricing.base_price !== "number" ||
        !Number.isFinite(tpl.pricing.base_price) ||
        tpl.pricing.base_price <= 0 ||
        !ALLOWED_CURRENCIES.has(tpl.pricing.currency)
      ) {
        errors.push(
          `${fullPath}: pricing must specify allow-listed currency and positive base_price`
        )
      }

      if (tpl.gallery !== undefined && tpl.gallery !== null) {
        if (!Array.isArray(tpl.gallery)) {
          errors.push(`${fullPath}: gallery must be an array when provided`)
        } else {
          for (let gIdx = 0; gIdx < tpl.gallery.length; gIdx += 1) {
            const g = tpl.gallery[gIdx]
            if (!g || typeof g !== "object" || typeof g.url !== "string" || !g.url.trim()) {
              errors.push(`${fullPath}: gallery[${gIdx}] must have a non-empty url`)
              continue
            }
            if (typeof g.alt !== "string" || !g.alt.trim()) {
              errors.push(`${fullPath}: gallery[${gIdx}] must have non-empty alt text`)
            }
            const cleanRel = g.url.trim().replace(/^\/+/, "")
            if (cleanRel.startsWith("img/")) {
              const imgDiskPath = join(dataDir, cleanRel)
              if (!existsSync(imgDiskPath)) {
                errors.push(`${fullPath}: gallery[${gIdx}] image not found at ${imgDiskPath}`)
              }
            }
          }
        }
      }

      const variantCount = axesValid ? countTemplateVariants(tpl.option_axes) : 0
      if (variantCount > MAX_TEMPLATE_VARIANTS) {
        errors.push(
          `${fullPath}: template expands to ${variantCount} variants, exceeding maximum ${MAX_TEMPLATE_VARIANTS}`
        )
      }

      templatesByHandle.set(tpl.handle, tpl)
      if (axesValid && variantCount > 0 && variantCount <= MAX_TEMPLATE_VARIANTS) {
        const variants = expandTemplateVariants(tpl.option_axes)
        templateVariantsByHandle.set(tpl.handle, variants)
        templateVariantKeys.set(
          tpl.handle,
          new Set(variants.map((v) => buildVariantKey(v)))
        )
      } else {
        templateVariantsByHandle.set(tpl.handle, [])
        templateVariantKeys.set(tpl.handle, new Set())
      }
      stats.templates += 1
    }
  }

  // 5. suppliers/suppliers.json
  const suppliersPath = join(dataDir, "suppliers/suppliers.json")
  const suppliersByCode = new Map()
  const allSupplierShipFromCountries = new Set()
  if (!existsSync(suppliersPath)) {
    errors.push(`${suppliersPath}: missing file`)
  } else {
    const suppliers = readJson(suppliersPath, errors)
    if (!Array.isArray(suppliers) || suppliers.length === 0) {
      errors.push(`${suppliersPath}: must be a non-empty JSON array`)
    } else {
      for (let i = 0; i < suppliers.length; i += 1) {
        const s = suppliers[i]
        if (!s || typeof s.code !== "string" || !/^[a-z0-9-]+$/.test(s.code)) {
          errors.push(`${suppliersPath}[${i}]: code must match ^[a-z0-9-]+$`)
          continue
        }
        if (suppliersByCode.has(s.code)) {
          errors.push(`${suppliersPath}[${i}]: duplicate supplier code "${s.code}"`)
          continue
        }
        if (typeof s.name !== "string" || !s.name.trim()) {
          errors.push(`${suppliersPath}[${i}]: missing string name`)
        }
        if (typeof s.adapter_key !== "string" || !ALLOWED_ADAPTER_KEYS.has(s.adapter_key)) {
          errors.push(
            `${suppliersPath}[${i}]: adapter_key must be one of dry-run, manual, merchize (got "${String(s.adapter_key)}")`
          )
        }
        if (typeof s.mode !== "string" || !ALLOWED_SUPPLIER_MODES.has(s.mode)) {
          errors.push(
            `${suppliersPath}[${i}]: mode must be one of dry-run, manual, live (got "${String(s.mode)}")`
          )
        }
        if (typeof s.active !== "boolean") {
          errors.push(`${suppliersPath}[${i}]: active must be boolean`)
        }
        if (!Array.isArray(s.ship_from_countries) || s.ship_from_countries.length === 0) {
          errors.push(`${suppliersPath}[${i}]: ship_from_countries must be a non-empty array`)
        } else {
          const seenShip = new Set()
          for (const cc of s.ship_from_countries) {
            if (typeof cc !== "string" || !/^[A-Z]{2}$/.test(cc)) {
              errors.push(
                `${suppliersPath}[${i}]: invalid ISO country "${String(cc)}" in ship_from_countries`
              )
            } else if (seenShip.has(cc)) {
              errors.push(
                `${suppliersPath}[${i}]: duplicate country "${cc}" in ship_from_countries`
              )
            } else {
              seenShip.add(cc)
              allSupplierShipFromCountries.add(cc)
            }
          }
        }
        suppliersByCode.set(s.code, s)
        stats.suppliers += 1
      }
    }
  }

  // 5b. suppliers/routing.json (R45: missing or invalid routing.json fails validation)
  const routingCheck = validateRoutingConfigFile(dataDir)
  if (!routingCheck.ok) {
    errors.push(...routingCheck.errors)
  }

  // 6. suppliers/sources/<supplier>.csv
  const sourcesDir = join(dataDir, "suppliers/sources")
  const allParsedSources = []
  if (!existsSync(sourcesDir)) {
    errors.push(`${sourcesDir}: missing directory`)
  } else {
    const csvFiles = readdirSync(sourcesDir).filter((f) => f.endsWith(".csv")).sort()
    if (csvFiles.length === 0) {
      errors.push(`${sourcesDir}: no supplier source CSV files found`)
    }
    for (const file of csvFiles) {
      const relFile = `suppliers/sources/${file}`
      const fullPath = join(sourcesDir, file)
      const supplierCode = file.replace(/\.csv$/, "")
      const supplier = suppliersByCode.get(supplierCode)
      if (!supplier) {
        errors.push(
          `${relFile} row 1 column supplier: file "${file}" references unknown supplier "${supplierCode}"`
        )
      }

      const parsedCsv = parseCsvFile(fullPath, REQUIRED_SOURCE_COLUMNS)
      if (!parsedCsv.ok) {
        for (const csvErr of parsedCsv.errors) {
          errors.push(`${relFile} ${csvErr}`)
        }
        if (parsedCsv.rows.length === 0) continue
      }

      const seenRowKeys = new Set()
      for (const { rowNumber, record } of parsedCsv.rows) {
        const tplHandle = record.template
        if (!tplHandle || !templatesByHandle.has(tplHandle)) {
          errors.push(
            `${relFile} row ${rowNumber} column template: unknown template "${tplHandle || ""}"`
          )
        }

        const parsedOpts = parseOptionValuesString(record.option_values)
        let variantKey = null
        if (!parsedOpts.ok) {
          errors.push(
            `${relFile} row ${rowNumber} column option_values: ${parsedOpts.error}`
          )
        } else if (tplHandle && templateVariantKeys.has(tplHandle)) {
          variantKey = buildVariantKey(parsedOpts.value)
          const validKeys = templateVariantKeys.get(tplHandle)
          if (!validKeys.has(variantKey)) {
            errors.push(
              `${relFile} row ${rowNumber} column option_values: variant "${record.option_values}" does not exist on template "${tplHandle}"`
            )
          }
        }

        if (!record.supplier_sku) {
          errors.push(`${relFile} row ${rowNumber} column supplier_sku: cannot be empty`)
        }

        const parsedCost = parseStrictDecimalToMinor(record.cost)
        if (!parsedCost.ok) {
          errors.push(`${relFile} row ${rowNumber} column cost: ${parsedCost.error}`)
        }

        const currency = String(record.currency || "").trim()
        if (!ALLOWED_CURRENCIES.has(currency)) {
          errors.push(
            `${relFile} row ${rowNumber} column currency: must be one of ${[...ALLOWED_CURRENCIES].join(", ")} (got "${record.currency}")`
          )
        }

        const prodMin = /^\d+$/.test(record.production_min || "")
          ? Number.parseInt(record.production_min, 10)
          : Number.NaN
        const prodMax = /^\d+$/.test(record.production_max || "")
          ? Number.parseInt(record.production_max, 10)
          : Number.NaN
        if (!Number.isInteger(prodMin) || prodMin < 0 || prodMin > 60) {
          errors.push(
            `${relFile} row ${rowNumber} column production_min: must be an integer between 0 and 60 (got "${record.production_min}")`
          )
        }
        if (!Number.isInteger(prodMax) || prodMax < 0 || prodMax > 60 || (Number.isInteger(prodMin) && prodMax < prodMin)) {
          errors.push(
            `${relFile} row ${rowNumber} column production_max: must be an integer between production_min and 60 (got "${record.production_max}")`
          )
        }

        const shipFrom = String(record.ship_from || "").trim()
        if (!/^[A-Z]{2}$/.test(shipFrom)) {
          errors.push(
            `${relFile} row ${rowNumber} column ship_from: must be a 2-letter ISO country code (got "${record.ship_from}")`
          )
        } else if (supplier && !supplier.ship_from_countries.includes(shipFrom)) {
          errors.push(
            `${relFile} row ${rowNumber} column ship_from: "${shipFrom}" is not listed in supplier "${supplierCode}" ship_from_countries`
          )
        }

        const rawDest = String(record.destinations ?? "").trim()
        const destParts = rawDest === "" ? [] : rawDest.split("|").map((s) => s.trim())
        const seenDests = new Set()
        let destsValid = true
        if (destParts.length === 0) {
          errors.push(
            `${relFile} row ${rowNumber} column destinations: cannot be empty`
          )
          destsValid = false
        } else {
          for (const d of destParts) {
            if (!d) {
              errors.push(
                `${relFile} row ${rowNumber} column destinations: contains empty entry (got "${record.destinations}")`
              )
              destsValid = false
              continue
            }
            if (!/^[A-Z]{2}$/.test(d)) {
              errors.push(
                `${relFile} row ${rowNumber} column destinations: "${d}" must be a 2-letter ISO code`
              )
              destsValid = false
              continue
            }
            if (
              siteCountries.size > 0 &&
              !siteCountries.has(d) &&
              !new Set(["US", "CA", "GB", "AU"]).has(d) &&
              !(supplier?.ship_from_countries || []).includes(d)
            ) {
              errors.push(
                `${relFile} row ${rowNumber} column destinations: "${d}" is not listed in data/site.json countries or supplier ship_from_countries`
              )
              destsValid = false
            }
            if (seenDests.has(d)) {
              errors.push(
                `${relFile} row ${rowNumber} column destinations: duplicate country "${d}"`
              )
              destsValid = false
            }
            seenDests.add(d)
          }
        }

        const priority = /^\d+$/.test(record.priority || "")
          ? Number.parseInt(record.priority, 10)
          : Number.NaN
        if (!Number.isInteger(priority) || priority < 1 || priority > 99) {
          errors.push(
            `${relFile} row ${rowNumber} column priority: must be an integer between 1 and 99 (got "${record.priority}")`
          )
        }

        if (record.active !== "true" && record.active !== "false") {
          errors.push(
            `${relFile} row ${rowNumber} column active: must be "true" or "false" (got "${record.active}")`
          )
        }

        if (record.placeholder !== "true" && record.placeholder !== "false") {
          errors.push(
            `${relFile} row ${rowNumber} column placeholder: must be "true" or "false" (got "${record.placeholder}")`
          )
        }

        if (tplHandle && variantKey && shipFrom) {
          const dupKey = `${tplHandle}::${variantKey}::${shipFrom}`
          if (seenRowKeys.has(dupKey)) {
            errors.push(
              `${relFile} row ${rowNumber} column option_values: duplicate row for (supplier="${supplierCode}", template="${tplHandle}", variant="${record.option_values}", ship_from="${shipFrom}")`
            )
          }
          seenRowKeys.add(dupKey)

          if (parsedCost.ok && destsValid && Number.isInteger(priority)) {
            allParsedSources.push({
              template_handle: tplHandle,
              variant_key: variantKey,
              supplier_code: supplierCode,
              supplier_sku: record.supplier_sku,
              cost_minor: parsedCost.value,
              currency,
              production_days_min: prodMin,
              production_days_max: prodMax,
              ship_from_country: shipFrom,
              destination_countries: destParts,
              priority,
              active: record.active === "true",
              supplier_active: Boolean(supplier?.active),
              placeholder: record.placeholder === "true",
            })
          }
        }
        stats.supplySources += 1
      }
    }
  }

  // 7. designs/*.json
  const designsDir = join(dataDir, "designs")
  const seenDesignUids = new Set()
  const seenProductHandles = new Set()
  const seenVariantSkus = new Map() // sku -> context
  const sellableTemplateHandles = new Set()
  const readyProductTypes = new Set()
  const readyFacetSlugs = new Set()

  if (!existsSync(designsDir)) {
    errors.push(`${designsDir}: missing directory`)
  } else {
    const designFiles = readdirSync(designsDir).filter((f) => f.endsWith(".json")).sort()
    if (designFiles.length === 0) {
      errors.push(`${designsDir}: no design JSON files found`)
    }
    for (const file of designFiles) {
      const relFile = `designs/${file}`
      const fullPath = join(designsDir, file)
      const designs = readJson(fullPath, errors)
      if (!Array.isArray(designs)) {
        errors.push(`${relFile}: must be a JSON array`)
        continue
      }
      for (let i = 0; i < designs.length; i += 1) {
        const d = designs[i]
        const ctx = `${relFile}[${i}] (${d?.uid || "unknown"})`
        if (!d || typeof d !== "object") {
          errors.push(`${ctx}: design must be an object`)
          continue
        }
        if (typeof d.uid !== "string" || !/^[a-z0-9-]+$/.test(d.uid)) {
          errors.push(`${ctx}: uid must be a lowercase slug string`)
        } else if (seenDesignUids.has(d.uid)) {
          errors.push(`${ctx}: duplicate design uid "${d.uid}"`)
        } else {
          seenDesignUids.add(d.uid)
        }

        if (typeof d.title !== "string" || !d.title.trim()) {
          errors.push(`${ctx}: missing title`)
        } else {
          if (d.title.length > 70) {
            errors.push(`${ctx}: title length ${d.title.length} exceeds maximum 70 characters`)
          }
          const titleHits = findBlockedTerms(d.title, blockedTerms)
          if (titleHits.length > 0) {
            errors.push(`${ctx}: title contains blocked term(s): ${titleHits.join(", ")}`)
          }
        }

        if (typeof d.pitch !== "string" || !d.pitch.trim()) {
          errors.push(`${ctx}: missing pitch`)
        } else {
          const pitchHits = findBlockedTerms(d.pitch, blockedTerms)
          if (pitchHits.length > 0) {
            errors.push(`${ctx}: pitch contains blocked term(s): ${pitchHits.join(", ")}`)
          }
        }

        if (d.status !== "draft" && d.status !== "ready") {
          errors.push(`${ctx}: status must be "draft" or "ready"`)
        }

        const tplList = Array.isArray(d.templates) ? d.templates : []
        if (tplList.length === 0) {
          errors.push(`${ctx}: templates must be a non-empty array`)
        } else {
          const seenOnDesign = new Set()
          for (const handle of tplList) {
            if (!templatesByHandle.has(handle)) {
              errors.push(`${ctx}: references unknown template "${handle}"`)
              continue
            }
            if (seenOnDesign.has(handle)) {
              errors.push(`${ctx}: duplicate template "${handle}" on design "${d.uid}"`)
            }
            seenOnDesign.add(handle)
          }
        }

        if (!d.tags || typeof d.tags !== "object") {
          errors.push(`${ctx}: missing tags object`)
        } else {
          for (const facetName of ["recipient", "occasion", "interest", "style"]) {
            const vals = d.tags[facetName]
            if (!Array.isArray(vals)) {
              errors.push(`${ctx}: tags.${facetName} must be an array`)
            } else {
              for (const val of vals) {
                if (!allowedFacets[facetName].has(val)) {
                  errors.push(`${ctx}: disallowed value "${val}" for facet "${facetName}"`)
                }
                const tagHits = findBlockedTerms(val, blockedTerms)
                if (tagHits.length > 0) {
                  errors.push(
                    `${ctx}: tags.${facetName} contains blocked term(s): ${tagHits.join(", ")}`
                  )
                }
              }
            }
          }
        }

        // Check blocked terms in sample_values
        if (d.sample_values != null) {
          const sampleStrings = []
          collectStrings(d.sample_values, sampleStrings)
          for (const sv of sampleStrings) {
            const svHits = findBlockedTerms(sv, blockedTerms)
            if (svHits.length > 0) {
              errors.push(
                `${ctx}: sample_values contains blocked term(s): ${svHits.join(", ")}`
              )
            }
          }
        }

        // Art images check
        if (!Array.isArray(d.art_image_paths)) {
          errors.push(`${ctx}: art_image_paths must be an array`)
        } else {
          if (d.status === "ready" && d.art_image_paths.length === 0) {
            errors.push(`${ctx}: ready design must have at least one art image`)
          }
          for (const imgPath of d.art_image_paths) {
            const imgCheck = validateImageFile(imgPath, dataDir)
            if (!imgCheck.ok) {
              errors.push(`${ctx}: art_image_paths: ${imgCheck.error}`)
            }
          }
        }

        // Print mode & print_art validation (T06-fixes items 1 & 2)
        const printMode = d.print_mode === undefined ? "art-and-text" : d.print_mode
        if (typeof printMode !== "string" || !ALLOWED_PRINT_MODES.has(printMode)) {
          errors.push(
            `${ctx}: print_mode must be "art-and-text" or "text-only" (got "${String(printMode)}")`
          )
        }
        if (d.print_art !== undefined && d.print_art !== null) {
          if (typeof d.print_art !== "object" || Array.isArray(d.print_art)) {
            errors.push(`${ctx}: print_art must be an object mapping template handle to print/*.png path`)
          } else {
            for (const [artKey, artPath] of Object.entries(d.print_art)) {
              const artTplHandle = artKey.split("@")[0]
              const tplForArt = templatesByHandle.get(artTplHandle)
              if (!tplList.includes(artTplHandle) || !tplForArt) {
                errors.push(
                  `${ctx}: print_art key "${artKey}" is not in design templates [${tplList.join(", ")}]`
                )
                continue
              }
              const artConfig = resolvePersonaliserConfig(
                tplForArt.personaliser_config,
                d.overrides,
                artTplHandle,
                tplForArt.version
              )
              const wanted = printArtKeysFor(artConfig, artTplHandle)
              if (!wanted.includes(artKey)) {
                errors.push(`${ctx}: print_art key "${artKey}" is never used (expected ${wanted.join(", ")})`)
                continue
              }
              const need = resolvePrintArtSpec(artConfig, tplForArt.print_area || {})
              const artCheck = validatePrintArtFile(artPath, dataDir, need.widthPx, need.heightPx)
              if (!artCheck.ok) {
                errors.push(`${ctx}: print_art[${artKey}]: ${artCheck.error}`)
              }
            }
          }
        }
        if (d.status === "ready") {
          for (const th of tplList) {
            const tplForBox = templatesByHandle.get(th)
            if (!tplForBox) continue
            const cfg = resolvePersonaliserConfig(tplForBox.personaliser_config, d.overrides, th, tplForBox.version)
            // Without the product face the print file cannot match the photo the customer approved.
            if (cfg?.fields?.length > 0 && cfg.stage?.image && !cfg.stage.print_box) {
              errors.push(`${ctx}: stage.print_box is required for template "${th}" (see print-guide.mjs)`)
            }
          }
        }
        if (d.status === "ready" && printMode === "art-and-text") {
          const printArtObj =
            d.print_art && typeof d.print_art === "object" && !Array.isArray(d.print_art)
              ? d.print_art
              : null
          const missingArt = tplList
            .filter((th) => templatesByHandle.has(th))
            .flatMap((th) => {
              const tplForKeys = templatesByHandle.get(th)
              return printArtKeysFor(
                resolvePersonaliserConfig(tplForKeys.personaliser_config, d.overrides, th, tplForKeys.version),
                th
              )
            })
            .filter((key) => !printArtObj || typeof printArtObj[key] !== "string" || !printArtObj[key].trim())
          if (missingArt.length > 0) {
            stats.missingPrintArtDesigns = (stats.missingPrintArtDesigns || 0) + 1
            if (strict) {
              errors.push(
                `strict mode: published design "${d.uid}" has print_mode "art-and-text" but is missing print_art for template(s): ${missingArt.join(", ")}`
              )
            }
          }
        }

        // Per-template product checks: handle uniqueness, SKU uniqueness, resolved personaliser config, pricing vs cost, compare-at
        for (const tplHandle of tplList) {
          const tpl = templatesByHandle.get(tplHandle)
          if (!tpl) continue

          // Handle uniqueness (item 1)
          const prodHandle = buildProductHandle(d.uid, tpl.handle)
          if (seenProductHandles.has(prodHandle)) {
            errors.push(
              `${ctx}: duplicate product handle "${prodHandle}" (collides with another product)`
            )
          } else {
            seenProductHandles.add(prodHandle)
          }

          // Resolved personaliser config validation (items 18 & 19)
          const resolvedCfg = resolvePersonaliserConfig(
            tpl.personaliser_config,
            d.overrides,
            tpl.handle
          )
          const cfgErrors = validatePersonaliserConfig(
            resolvedCfg,
            dataDir,
            `${ctx} [${tpl.handle}]`
          )
          errors.push(...cfgErrors)

          // Variant-level checks: SKU uniqueness (item 2), price vs cost & compare-at (item 11), strict placeholder (item 10)
          const variants = templateVariantsByHandle.get(tpl.handle) || []
          const isSellable =
            d.status === "ready" &&
            Array.isArray(d.art_image_paths) &&
            d.art_image_paths.length > 0

          let hasUsAvailable = false
          let allPricesPositive = variants.length > 0

          for (const combo of variants) {
            const sku = buildVariantSku(d.uid, tpl.handle, tpl.option_axes, combo)
            if (seenVariantSkus.has(sku)) {
              errors.push(
                `${ctx}: duplicate variant SKU "${sku}" (already used by ${seenVariantSkus.get(sku)})`
              )
            } else {
              seenVariantSkus.set(sku, `${prodHandle}`)
            }

            const { amount, amountMinor, compareAt } = computeVariantPrice(tpl, d, combo)
            if (!Number.isFinite(amount) || amount <= 0) {
              allPricesPositive = false
              errors.push(
                `${ctx} [${tpl.handle}] variant ${buildVariantKey(combo)}: price must be positive (got ${amount})`
              )
            }
            if (d.compare_at_price !== undefined && d.compare_at_price !== null) {
              if (
                typeof d.compare_at_price !== "number" ||
                !Number.isFinite(d.compare_at_price) ||
                compareAt === null ||
                compareAt <= amount
              ) {
                errors.push(
                  `${ctx} [${tpl.handle}] variant ${buildVariantKey(combo)}: compare_at_price (${String(d.compare_at_price)}) must be strictly above price (${amount})`
                )
              }
            }

            const vKey = buildVariantKey(combo)
            const usSource = selectSupplySourceFromList(allParsedSources, {
              templateHandle: tpl.handle,
              variantKey: vKey,
              destinationCountry: "US",
            })

            if (usSource) {
              hasUsAvailable = true
              const tplCurrency = String(tpl.pricing?.currency || "USD").toUpperCase()
              if (usSource.currency === tplCurrency) {
                if (amountMinor <= usSource.cost_minor) {
                  errors.push(
                    `${ctx} [${tpl.handle}] variant ${vKey}: price ${amount.toFixed(2)} ${tplCurrency} must be strictly above selected US source cost ${(usSource.cost_minor / 100).toFixed(2)} ${usSource.currency} (${usSource.supplier_code})`
                  )
                }
              } else {
                warnings.push(
                  `${ctx} [${tpl.handle}] variant ${vKey}: skipped price vs cost check because template currency (${tplCurrency}) differs from source currency (${usSource.currency})`
                )
              }

              if (strict && isSellable && usSource.placeholder) {
                errors.push(
                  `strict mode: sellable variant "${prodHandle}" [${vKey}] depends on placeholder supply source "${usSource.supplier_code}"`
                )
              }
            }
          }

          if (isSellable && hasUsAvailable && allPricesPositive) {
            sellableTemplateHandles.add(tpl.handle)
            readyProductTypes.add(String(tpl.product_type || "").toLowerCase())
            const tagsObj = d.tags && typeof d.tags === "object" ? d.tags : {}
            for (const facetKey of ["recipient", "occasion", "interest", "style"]) {
              const vals = Array.isArray(tagsObj[facetKey]) ? tagsObj[facetKey] : []
              for (const val of vals) {
                if (typeof val === "string" && val.trim()) {
                  readyFacetSlugs.add(val.trim().toLowerCase())
                }
              }
            }
            stats.readyProducts += 1
          } else {
            stats.draftProducts += 1
          }
        }
        stats.designs += 1
      }
    }
  }

  // 8. Every template variant has at least one active US supply source
  for (const [handle, requiredKeys] of templateVariantKeys.entries()) {
    for (const vKey of requiredKeys) {
      const selected = selectSupplySourceFromList(allParsedSources, {
        templateHandle: handle,
        variantKey: vKey,
        destinationCountry: "US",
      })
      if (!selected) {
        const severity = sellableTemplateHandles.has(handle)
          ? "sellable variant"
          : "template variant"
        errors.push(
          `supply coverage: ${severity} "${handle}" [${vKey}] has no active supply source for US`
        )
      }
    }
  }

  // 8b. Validate data/pricing.json quantity breaks against selected supplier costs
  const pricingPath = join(dataDir, "pricing.json")
  if (existsSync(pricingPath)) {
    const pricingCfg = readJson(pricingPath, errors)
    if (pricingCfg && typeof pricingCfg === "object") {
      const qBreaks = pricingCfg.quantityBreaks
      if (qBreaks !== undefined && (typeof qBreaks !== "object" || qBreaks === null || Array.isArray(qBreaks))) {
        errors.push(`${pricingPath}: quantityBreaks must be an object keyed by product_type`)
      } else if (qBreaks) {
        for (const [productTypeKey, entry] of Object.entries(qBreaks)) {
          const tiers = Array.isArray(entry?.tiers) ? entry.tiers : null
          if (!tiers || tiers.length === 0) {
            errors.push(`${pricingPath}: quantityBreaks.${productTypeKey}.tiers must be a non-empty array`)
            continue
          }
          let prevMin = 1
          let prevPct = 0
          for (let ti = 0; ti < tiers.length; ti += 1) {
            const tier = tiers[ti]
            const minQty = tier?.minQty
            const pct = tier?.percentOff
            if (!Number.isInteger(minQty) || minQty < 2 || minQty <= prevMin) {
              errors.push(`${pricingPath}: quantityBreaks.${productTypeKey}.tiers[${ti}].minQty must be a strictly increasing integer >= 2`)
            }
            if (typeof pct !== "number" || !Number.isFinite(pct) || pct <= prevPct || pct >= 90) {
              errors.push(`${pricingPath}: quantityBreaks.${productTypeKey}.tiers[${ti}].percentOff must be strictly increasing between 1 and 89`)
            }
            prevMin = typeof minQty === "number" ? minQty : prevMin
            prevPct = typeof pct === "number" ? pct : prevPct
          }

          // Check every template matching this product_type across all its variants
          for (const [tplHandle, tpl] of templatesByHandle.entries()) {
            if (String(tpl.product_type || "").toLowerCase() !== productTypeKey.toLowerCase()) continue
            const variants = templateVariantsByHandle.get(tplHandle) || []
            const tplCurrency = String(tpl.pricing?.currency || "USD").toUpperCase()
            for (const combo of variants) {
              const vKey = buildVariantKey(combo)
              const baseAmt = computeVariantPrice(tpl, {}, combo).amount
              const usSource = selectSupplySourceFromList(allParsedSources, {
                templateHandle: tplHandle,
                variantKey: vKey,
                destinationCountry: "US",
              })
              if (!usSource || usSource.currency !== tplCurrency) continue
              for (const tier of tiers) {
                if (typeof tier?.percentOff !== "number" || !Number.isFinite(tier.percentOff)) continue
                const discountedUnit = Math.round(baseAmt * (1 - tier.percentOff / 100) * 100) / 100
                const discountedMinor = Math.round(discountedUnit * 100)
                if (discountedMinor <= usSource.cost_minor) {
                  errors.push(
                    `${pricingPath}: quantity break ${tier.minQty}+ (-${tier.percentOff}%) on template "${tplHandle}" [${vKey}] yields ${discountedUnit.toFixed(2)} ${tplCurrency}, which is at or below selected US supplier cost ${(usSource.cost_minor / 100).toFixed(2)} ${usSource.currency} (${usSource.supplier_code})`
                  )
                }
              }
            }
          }
        }
      }
    }
  }

  if (!strict && (stats.missingPrintArtDesigns || 0) > 0) {
    warnings.push(
      `print_art_missing: ${stats.missingPrintArtDesigns} published art-and-text design(s) have no print_art file (will park in needs_attention if ordered; fails --strict)`
    )
  }

  // 9. Warn if any home topic tile in site.json has no matching ready products
  for (const topic of siteTopics) {
    if (!topic || typeof topic !== "object") continue
    const slug = String(topic.slug || "").trim().toLowerCase()
    const href = String(topic.href || "").trim().toLowerCase()
    if (!slug && !href) continue

    let hasProduct = false
    const shopMatch = href.match(/^\/shop\/([a-z0-9-]+)$/)
    const exploreMatch = href.match(/^\/explore\/([a-z0-9-]+)$/)
    if (shopMatch) {
      hasProduct = readyProductTypes.has(shopMatch[1])
    } else if (exploreMatch) {
      hasProduct =
        readyFacetSlugs.has(exploreMatch[1]) || readyProductTypes.has(exploreMatch[1])
    } else if (slug) {
      hasProduct = readyProductTypes.has(slug) || readyFacetSlugs.has(slug)
    }

    if (!hasProduct) {
      warnings.push(
        `site.json topic "${slug || href}" has no matching ready products (tile will be hidden on home)`
      )
    }
  }

  return { ok: errors.length === 0, errors, warnings, stats }
}

const isDirectRun =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectRun) {
  const dirArgIdx = process.argv.indexOf("--data-dir")
  const dataDir =
    dirArgIdx !== -1 && process.argv[dirArgIdx + 1]
      ? resolve(process.argv[dirArgIdx + 1])
      : DEFAULT_DATA_DIR
  const strict = process.argv.includes("--strict")
  const result = validateCatalog(dataDir, { strict })
  for (const warn of result.warnings) {
    console.warn(`WARN: ${warn}`)
  }
  if (!result.ok) {
    console.error(`CATALOG VALIDATION FAILED (${result.errors.length} error(s)):`)
    for (const err of result.errors) {
      console.error(`  - ${err}`)
    }
    process.exit(1)
  }
  console.log(
    `CATALOG VALIDATION OK${strict ? " (strict)" : ""}: ${result.stats.groups} groups, ${result.stats.templates} templates, ` +
      `${result.stats.suppliers} suppliers, ${result.stats.supplySources} supply sources, ` +
      `${result.stats.designs} designs (${result.stats.readyProducts} published, ${result.stats.draftProducts} draft)`
  )
}
