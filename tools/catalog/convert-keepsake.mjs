import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, "../..")
const DEFAULT_KEEPSAKE_DIR = resolve(REPO_ROOT, "../keepsake-pod-theme/dev")
const DATA_DIR = resolve(REPO_ROOT, "data")

const STYLE_BY_UID = {
  wreath: ["botanical", "classic"],
  garden: ["botanical"],
  plaque: ["modern"],
  light: ["celestial"],
  blanket: ["classic"],
  canvas: ["celestial", "minimalist"],
  sign: ["botanical", "rustic"],
  keychain: ["minimalist"],
  tumbler: ["playful"],
  tshirt: ["playful"],
  pillow: ["classic"],
  cardinal: ["classic"],
  dadmug: ["rustic"],
  tree: ["classic"],
  bunch: ["botanical"],
  hearts: ["playful"],
  babylight: ["playful"],
  babyblanket: ["playful"],
  babyorn: ["classic"],
  petkey: ["minimalist"],
  couplekey: ["minimalist"],
  petplaque: ["classic"],
  faithsign: ["rustic"],
  anniv: ["botanical", "classic"],
  couplelight: ["modern"],
  funnymug: ["playful"],
  booklight: ["classic"],
  bookmug: ["vintage"],
  gardensign: ["botanical", "rustic"],
  kitchensign: ["rustic"],
  cookorn: ["playful"],
  travelcanvas: ["rustic"],
  travelkey: ["vintage"],
  campsign: ["rustic"],
  golfmug: ["playful"],
  golftumbler: ["modern"],
  friendplaque: ["playful"],
}

function collectImageRefs(value, out) {
  if (!value) return
  if (typeof value === "string") {
    if (/^img\/.+\.(jpg|jpeg|png|webp|svg)$/i.test(value)) {
      out.add(value)
    }
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectImageRefs(item, out)
    return
  }
  if (typeof value === "object") {
    for (const v of Object.values(value)) collectImageRefs(v, out)
  }
}

function buildOverrides(rawDesign, templateConfig) {
  const overrides = {}
  if (typeof rawDesign.title === "string" && rawDesign.title !== templateConfig.title) {
    overrides.title = rawDesign.title
  }
  if (typeof rawDesign.review === "boolean" && rawDesign.review !== templateConfig.review) {
    overrides.review = rawDesign.review
  }
  if (rawDesign.stage && typeof rawDesign.stage === "object") {
    overrides.stage = structuredClone(rawDesign.stage)
  }

  const baseFields = Array.isArray(templateConfig.fields) ? templateConfig.fields : []
  const designFields = Array.isArray(rawDesign.fields) ? rawDesign.fields : []

  // Remove template default fields so the design's exact field sequence is preserved cleanly,
  // unless the very first field matches the template's single default field id.
  const fieldOverrides = {}
  const addFields = []

  if (
    baseFields.length === 1 &&
    designFields.length > 0 &&
    designFields[0].id === baseFields[0].id
  ) {
    fieldOverrides[baseFields[0].id] = structuredClone(designFields[0])
    for (let i = 1; i < designFields.length; i += 1) {
      addFields.push(structuredClone(designFields[i]))
    }
  } else {
    for (const bf of baseFields) {
      fieldOverrides[bf.id] = null
    }
    for (const df of designFields) {
      addFields.push(structuredClone(df))
    }
  }

  if (Object.keys(fieldOverrides).length > 0) {
    overrides.fields = fieldOverrides
  }
  if (addFields.length > 0) {
    overrides.add = addFields
  }
  return overrides
}

function main() {
  const sourceDir = process.argv[2] ? resolve(process.argv[2]) : DEFAULT_KEEPSAKE_DIR
  const sourceJsonPath = join(sourceDir, "designs.json")
  if (!existsSync(sourceJsonPath)) {
    console.error(`Source file not found: ${sourceJsonPath}`)
    process.exit(1)
  }

  const rawDesigns = JSON.parse(readFileSync(sourceJsonPath, "utf8"))
  const templatesDir = join(DATA_DIR, "templates")
  const outDesignsDir = join(DATA_DIR, "designs")
  const outImgDir = join(DATA_DIR, "img")
  mkdirSync(outDesignsDir, { recursive: true })
  mkdirSync(outImgDir, { recursive: true })

  const templateCache = new Map()
  const loadTemplate = (handle) => {
    if (!templateCache.has(handle)) {
      const p = join(templatesDir, `${handle}.json`)
      if (!existsSync(p)) {
        throw new Error(`Template "${handle}" not found at ${p}`)
      }
      templateCache.set(handle, JSON.parse(readFileSync(p, "utf8")))
    }
    return templateCache.get(handle)
  }

  const allImages = new Set()
  const converted = []

  for (const [uid, entry] of Object.entries(rawDesigns)) {
    const prod = entry.product
    const templateHandle = prod.tags.type
    const template = loadTemplate(templateHandle)

    collectImageRefs(entry, allImages)

    const priceUsd = Number((prod.price / 100).toFixed(2))
    const compareUsd =
      typeof prod.compare === "number" && prod.compare > prod.price
        ? Number((prod.compare / 100).toFixed(2))
        : null

    const designRecord = {
      uid,
      title: prod.title,
      pitch: prod.pitch,
      templates: [templateHandle],
      price: priceUsd,
      compare_at_price: compareUsd,
      tags: {
        recipient: Array.isArray(prod.tags.for) ? [...prod.tags.for] : [],
        occasion: Array.isArray(prod.tags.occasion) ? [...prod.tags.occasion] : [],
        interest: Array.isArray(prod.tags.interest) ? [...prod.tags.interest] : [],
        style: STYLE_BY_UID[uid] ? [...STYLE_BY_UID[uid]] : ["classic"],
      },
      art_image_paths: Array.isArray(prod.photos) ? [...prod.photos] : [],
      sample_values: prod.sample && typeof prod.sample === "object" ? prod.sample : null,
      overrides: buildOverrides(entry, template.personaliser_config),
      status: "ready",
    }

    converted.push(designRecord)
  }

  let copiedCount = 0
  for (const relPath of [...allImages].sort()) {
    const src = join(sourceDir, relPath)
    const dst = join(DATA_DIR, relPath)
    if (!existsSync(src)) {
      throw new Error(`Referenced image missing in source: ${src}`)
    }
    mkdirSync(dirname(dst), { recursive: true })
    copyFileSync(src, dst)
    copiedCount += 1
  }

  const outPath = join(outDesignsDir, "keepsake.json")
  writeFileSync(outPath, JSON.stringify(converted, null, 2) + "\n", "utf8")
  console.log(
    `Converted ${converted.length} Keepsake designs to ${outPath} and copied ${copiedCount} images to ${outImgDir}`
  )
}

main()
