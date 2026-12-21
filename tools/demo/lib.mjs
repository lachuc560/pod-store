import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = dirname(fileURLToPath(import.meta.url))
export const ROOT_DIR = resolve(__dirname, "../..")

export const DEMO_SEED = 20261203

export const DEMO_TABLES = [
  "pod_review",
  "pod_review_photo",
  "pod_review_helpful_vote",
  "pod_storefront_event",
  "pod_product_order_counter",
]

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"])

/**
 * Loads key=value pairs from apps/backend/.env without overriding values already present in env.
 */
export function loadBackendEnvDefaults(baseEnv = process.env, rootDir = ROOT_DIR) {
  const merged = { ...baseEnv }
  const envPath = join(rootDir, "apps", "backend", ".env")
  if (!existsSync(envPath)) return merged
  const lines = readFileSync(envPath, "utf8").split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#")) continue
    const idx = trimmed.indexOf("=")
    if (idx <= 0) continue
    const key = trimmed.slice(0, idx).trim()
    if (merged[key] !== undefined && merged[key] !== "") continue
    const rawVal = trimmed.slice(idx + 1).trim()
    const unquoted =
      (rawVal.startsWith('"') && rawVal.endsWith('"')) ||
      (rawVal.startsWith("'") && rawVal.endsWith("'"))
        ? rawVal.slice(1, -1)
        : rawVal
    merged[key] = unquoted
  }
  return merged
}

export function isLocalDatabaseUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return false
  try {
    const parsed = new URL(rawUrl.trim())
    const host = parsed.hostname.toLowerCase()
    return LOCAL_HOSTS.has(host)
  } catch {
    return false
  }
}

/**
 * Safety guard for demo seeding: refuses production and refuses any non-local database URL.
 */
export function assertSafeDemoEnvironment(env = process.env) {
  const nodeEnv = typeof env.NODE_ENV === "string" ? env.NODE_ENV.trim().toLowerCase() : ""
  if (nodeEnv === "production") {
    throw new Error("Refusing to seed demo data when NODE_ENV=production.")
  }
  const dbUrl = typeof env.DATABASE_URL === "string" ? env.DATABASE_URL.trim() : ""
  if (!dbUrl) {
    throw new Error("Refusing to seed demo data: DATABASE_URL is not set.")
  }
  if (!isLocalDatabaseUrl(dbUrl)) {
    let host = "<invalid>"
    try {
      host = new URL(dbUrl).hostname
    } catch {
      // keep <invalid>
    }
    throw new Error(
      `Refusing to seed demo data against non-local database host "${host}". Only localhost, 127.0.0.1, or ::1 are allowed.`
    )
  }
}

export function loadPgModule(rootDir = ROOT_DIR) {
  const req = createRequire(import.meta.url)
  const medusaFrameworkPath = req.resolve("@medusajs/framework", {
    paths: [join(rootDir, "apps", "backend")],
  })
  const pgPath = req.resolve("pg", { paths: [medusaFrameworkPath] })
  return req(pgPath)
}

export async function withPgClient(databaseUrl, fn, rootDir = ROOT_DIR) {
  const pg = loadPgModule(rootDir)
  const Client = pg.Client || pg.default?.Client
  const client = new Client({ connectionString: databaseUrl })
  await client.connect()
  try {
    return await fn(client)
  } finally {
    await client.end()
  }
}

export function loadBlockedTerms(rootDir = ROOT_DIR) {
  const filePath = join(rootDir, "data", "blocked-terms.txt")
  if (!existsSync(filePath)) return []
  return readFileSync(filePath, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim().toLowerCase())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

export function compileBlockedTermMatchers(terms) {
  return terms.map((term) => ({
    term,
    regex: new RegExp(`(?<![a-z0-9])${escapeRegExp(term)}(?![a-z0-9])`, "i"),
  }))
}

export function findBlockedTerm(text, matchers) {
  const value = String(text || "")
  for (const m of matchers) {
    if (m.regex.test(value)) return m.term
  }
  return null
}

/**
 * Deterministic 32-bit PRNG (Mulberry32).
 */
export function createRng(seed = DEMO_SEED) {
  let state = seed >>> 0
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function pick(rng, list) {
  return list[Math.floor(rng() * list.length)]
}

function randInt(rng, min, max) {
  return min + Math.floor(rng() * (max - min + 1))
}

const FIRST_NAMES = [
  "Hannah",
  "Daniel",
  "Priya",
  "Owen",
  "Maya",
  "Noah",
  "Claire",
  "Samir",
  "Rachel",
  "Caleb",
  "Tessa",
  "Jonah",
  "Naomi",
  "Gavin",
  "Elena",
  "Marcus",
  "Lydia",
  "Ethan",
  "Nora",
  "Isaac",
  "Audrey",
  "Trevor",
  "Mina",
  "Colin",
  "Keiko",
  "Devon",
  "Leah",
  "Grant",
  "Sonia",
  "Wesley",
  "Avery",
  "Julian",
  "Talia",
  "Ben",
  "Farah",
  "Victor",
  "Iris",
  "Nolan",
  "Camille",
  "Hector",
  "Maren",
  "Desmond",
]

const LAST_INITIALS = [
  "A",
  "B",
  "C",
  "D",
  "E",
  "F",
  "G",
  "H",
  "J",
  "K",
  "L",
  "M",
  "N",
  "P",
  "R",
  "S",
  "T",
  "V",
  "W",
]

const PRODUCT_TYPE_WORDS = {
  mug: { noun: "mug", material: "ceramic finish", sizeNote: "the 11 oz size feels just right in hand" },
  ornament: { noun: "ornament", material: "glossy ceramic finish", sizeNote: "the size hangs neatly on the tree" },
  blanket: { noun: "blanket", material: "soft fleece material", sizeNote: "the large size covers the sofa well" },
  plaque: { noun: "plaque", material: "clear acrylic finish", sizeNote: "the size fits nicely on a desk shelf" },
  sign: { noun: "sign", material: "sturdy wood finish", sizeNote: "the medium size looks balanced on the wall" },
  canvas: { noun: "canvas", material: "thick canvas wrap", sizeNote: "the medium size fills the wall cleanly" },
  light: { noun: "night light", material: "clear acrylic panel", sizeNote: "the compact size sits well on a nightstand" },
  keychain: { noun: "keychain", material: "sturdy metal finish", sizeNote: "the compact size fits easily in a pocket" },
  tumbler: { noun: "tumbler", material: "solid insulated finish", sizeNote: "the size fits a standard cup holder" },
  pillow: { noun: "pillow", material: "soft woven fabric", sizeNote: "the size looks plump on our armchair" },
  tshirt: { noun: "shirt", material: "soft cotton fabric", sizeNote: "the fit is true to size and comfortable" },
  hoodie: { noun: "hoodie", material: "thick warm fleece", sizeNote: "the fit is true to size and comfy" },
  sweatshirt: { noun: "sweatshirt", material: "soft medium weight fleece", sizeNote: "the fit is true to size" },
  poster: { noun: "poster", material: "heavy matte paper", sizeNote: "the size slid straight into a standard frame" },
}

function getTypeWords(productType) {
  const key = String(productType || "").trim().toLowerCase()
  return (
    PRODUCT_TYPE_WORDS[key] || {
      noun: "item",
      material: "sturdy finish",
      sizeNote: "the size matched the listing details",
    }
  )
}

const POSITIVE_TITLES = [
  "Crisp print and fast delivery",
  "Matched the live preview",
  "Thoughtful personalized gift",
  "Rich color and sturdy quality",
  "Arrived safely and on time",
  "Family loved this keepsake",
  "Sharp lettering and clean finish",
  "Great gift for Christmas",
  "Well packed and vivid print",
  "True to size and clear print",
  "Quick shipping and lovely detail",
  "Happy with the custom name layout",
]

const NEUTRAL_TITLES = [
  "Nice print, delivery took a bit",
  "Good gift overall",
  "Decent quality for the price",
  "Color slightly softer than expected",
  "Solid item with minor box dent",
]

const NEGATIVE_TITLES = [
  "Shipping ran late for our event",
  "Size felt smaller than I pictured",
  "Print color looked a little muted",
  "Needed support help with a reprint",
]

const POSITIVE_SNIPPETS_A = [
  (w) => `The print on this ${w.noun} is sharp and the colors look vivid in person.`,
  (w) => `Every custom name and date came out with crisp lettering that matched the live preview.`,
  (w) => `I bought this ${w.noun} as a gift for mom and she was so happy when she opened it.`,
  (w) => `The ${w.material} feels weighty and well made, and the detail in the print is clear.`,
  (w) => `Ordered this keepsake for our anniversary and the color and font looked clean right out of the box.`,
  (w) => `Shipping was fast and tracking updated right up until delivery arrived early.`,
  (w) => `Great present for dad and ${w.sizeNote}.`,
  (w) => `Really pleased with the personalized layout and the rich print quality on the ${w.noun}.`,
]

const POSITIVE_SNIPPETS_B = [
  (w) => `It was packed safely in a sturdy box and arrived completely intact.`,
  (w) => `Also ${w.sizeNote}, which made it an easy gift choice for family.`,
  (w) => `Delivery arrived on time for Christmas and the wrapping kept everything protected.`,
  (w) => `The spelling was exact, the colors did not fade after unpacking, and the finish looks clean.`,
  (w) => `Customer support answered a quick question about my custom font right away.`,
  (w) => `The ${w.material} and crisp color detail make it feel like a lasting keepsake.`,
  (w) => `Packed carefully with zero damage and fast shipping to our home.`,
  (w) => `My wife loved the personalisation and the quality of the ${w.noun} exceeded expectations.`,
]

const NEUTRAL_BODIES = [
  (w) =>
    `The print detail on the ${w.noun} is clear and the custom name spelling is right. Shipping took two extra days compared to my guess, though it still arrived intact in a tidy box.`,
  (w) =>
    `Nice ${w.material} and clean lettering. The color tone is slightly softer than on my screen, and ${w.sizeNote}, so it still worked nicely as a family gift.`,
  (w) =>
    `Good quality overall for a personalized present. The outer package had a small crease on delivery, but the ${w.noun} inside was well protected and undamaged.`,
]

const NEGATIVE_BODIES = [
  (w) =>
    `The custom print looked neat, but delivery arrived two days after the birthday dinner. Support was responsive when I asked about tracking.`,
  (w) =>
    `The ${w.noun} size felt a bit smaller than I expected for a gift, and one color looked slightly muted compared to my phone screen.`,
  (w) =>
    `My first parcel had a small scuff near the edge of the print. The customer support team arranged a helpful replacement quickly, though the wait was frustrating.`,
]

function pickRating(rng) {
  const r = rng()
  if (r < 0.62) return 5
  if (r < 0.86) return 4
  if (r < 0.94) return 3
  if (r < 0.98) return 2
  return 1
}

function deterministicHash(seedStr) {
  return createHash("sha256").update(seedStr).digest("hex").slice(0, 24)
}

/**
 * Pure deterministic builder for demo reviews, review photos, helpful votes,
 * storefront events, and 30-day order-line counters.
 */
export function buildDemoDataset(products, options = {}) {
  const seed = options.seed ?? DEMO_SEED
  const rng = createRng(seed)
  const blockedTerms = options.blockedTerms ?? loadBlockedTerms(options.rootDir ?? ROOT_DIR)
  const matchers = compileBlockedTermMatchers(blockedTerms)

  const now = options.now instanceof Date ? options.now : new Date()
  // Anchor to UTC midnight so same-day reruns produce identical timestamps and counts
  const anchorMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 12, 0, 0)
  const DAY_MS = 24 * 60 * 60 * 1000
  const HOUR_MS = 60 * 60 * 1000

  const published = [...products]
    .filter((p) => p && p.id && p.handle)
    .sort((a, b) => a.handle.localeCompare(b.handle))

  if (published.length === 0) {
    return {
      reviews: [],
      reviewPhotos: [],
      helpfulVotes: [],
      events: [],
      orderCounters: [],
    }
  }

  // Reserve ~1/5 of published products with 0 reviews so empty states remain visible.
  // Explicitly include garden-mug and cookorn-ornament when present so /shop/mug and /shop/ornament
  // show both rated and unrated items cleanly.
  const emptyTarget = Math.max(1, Math.round(published.length * 0.2))
  const emptyHandles = new Set()
  for (const preferred of ["garden-mug", "cookorn-ornament", "pine-ridge-classic-sweatshirt"]) {
    if (emptyHandles.size < emptyTarget && published.some((p) => p.handle === preferred)) {
      emptyHandles.add(preferred)
    }
  }
  const nonEmptyPool = published.filter((p) => !emptyHandles.has(p.handle))
  // Pick additional empty products spread deterministically across the sorted list
  let strideIdx = 3
  while (emptyHandles.size < emptyTarget && nonEmptyPool.length > 0) {
    const candidate = nonEmptyPool[strideIdx % nonEmptyPool.length]
    if (
      !emptyHandles.has(candidate.handle) &&
      candidate.handle !== "wreath-ornament" &&
      candidate.handle !== "bookmug-mug" &&
      candidate.handle !== "blanket-blanket"
    ) {
      emptyHandles.add(candidate.handle)
    }
    strideIdx += 4
    if (strideIdx > published.length * 6) break
  }

  // Pick 3 hero products with 40 to 90 reviews each (total ~188 across the 3 heroes)
  const heroCounts = [78, 62, 48]
  const preferredHeroes = ["wreath-ornament", "bookmug-mug", "blanket-blanket"]
  const heroHandles = new Map()
  let heroIdx = 0
  for (const h of preferredHeroes) {
    if (
      heroIdx < heroCounts.length &&
      published.some((p) => p.handle === h) &&
      !emptyHandles.has(h)
    ) {
      heroHandles.set(h, heroCounts[heroIdx])
      heroIdx += 1
    }
  }
  for (const p of published) {
    if (heroIdx >= heroCounts.length) break
    if (emptyHandles.has(p.handle) || heroHandles.has(p.handle) || p.demo) continue
    heroHandles.set(p.handle, heroCounts[heroIdx])
    heroIdx += 1
  }

  // Assign 5 to 25 reviews to remaining products so total reviews stay in 300..400 (target ~355)
  const regularProducts = published.filter(
    (p) => !emptyHandles.has(p.handle) && !heroHandles.has(p.handle)
  )
  const heroTotal = [...heroHandles.values()].reduce((a, b) => a + b, 0)
  const targetGrandTotal = 355
  const budgetForRegular = Math.max(regularProducts.length * 5, targetGrandTotal - heroTotal)

  const countByHandle = new Map()
  for (const p of published) {
    if (emptyHandles.has(p.handle)) {
      countByHandle.set(p.handle, 0)
    } else if (heroHandles.has(p.handle)) {
      countByHandle.set(p.handle, heroHandles.get(p.handle))
    }
  }

  // Assign uneven counts in [5, 22] for regular products and normalize to hit 300..400 cleanly
  const rawWeights = regularProducts.map(() => 5 + Math.floor(rng() * 14))
  const rawSum = rawWeights.reduce((a, b) => a + b, 0) || 1
  let assignedRegular = 0
  regularProducts.forEach((p, idx) => {
    const scaled = Math.max(5, Math.min(25, Math.round((rawWeights[idx] / rawSum) * budgetForRegular)))
    countByHandle.set(p.handle, scaled)
    assignedRegular += scaled
  })

  // Clamp grand total strictly within [300, 400] when catalogue is large enough
  let grandTotal = heroTotal + assignedRegular
  if (regularProducts.length > 0) {
    let adjustIdx = 0
    while (grandTotal > 395 && adjustIdx < regularProducts.length * 5) {
      const p = regularProducts[adjustIdx % regularProducts.length]
      const cur = countByHandle.get(p.handle) ?? 5
      if (cur > 5) {
        countByHandle.set(p.handle, cur - 1)
        grandTotal -= 1
      }
      adjustIdx += 1
    }
    adjustIdx = 0
    while (grandTotal < 310 && adjustIdx < regularProducts.length * 5) {
      const p = regularProducts[adjustIdx % regularProducts.length]
      const cur = countByHandle.get(p.handle) ?? 5
      if (cur < 25) {
        countByHandle.set(p.handle, cur + 1)
        grandTotal += 1
      }
      adjustIdx += 1
    }
  }

  const reviews = []
  const reviewPhotos = []
  const helpfulVotes = []

  let reviewSeq = 0
  let photoSeq = 0
  let voteSeq = 0

  for (const product of published) {
    const count = countByHandle.get(product.handle) ?? 0
    if (count <= 0) continue

    const productImages = [
      ...(product.thumbnail ? [product.thumbnail] : []),
      ...(Array.isArray(product.images) ? product.images : []),
    ]
      .map((u) => (typeof u === "string" ? u.trim() : ""))
      .filter((u, i, arr) => u.length > 0 && arr.indexOf(u) === i)

    const typeWords = getTypeWords(product.product_type)

    for (let i = 0; i < count; i += 1) {
      reviewSeq += 1
      const rating = pickRating(rng)
      const firstName = pick(rng, FIRST_NAMES)
      const lastInitial = pick(rng, LAST_INITIALS)
      const authorName = `${firstName} ${lastInitial}.`

      let title
      let body
      if (rating >= 4) {
        title = pick(rng, POSITIVE_TITLES)
        const partA = pick(rng, POSITIVE_SNIPPETS_A)(typeWords)
        const partB = pick(rng, POSITIVE_SNIPPETS_B)(typeWords)
        body = `${partA} ${partB}`
      } else if (rating === 3) {
        title = pick(rng, NEUTRAL_TITLES)
        body = pick(rng, NEUTRAL_BODIES)(typeWords)
      } else {
        title = pick(rng, NEGATIVE_TITLES)
        body = pick(rng, NEGATIVE_BODIES)(typeWords)
      }

      for (const field of [authorName, title, body]) {
        const blocked = findBlockedTerm(field, matchers)
        if (blocked) {
          throw new Error(`Demo review text matched blocked term "${blocked}": ${field}`)
        }
      }

      // Date over the last 120 days
      const daysAgo = Math.floor(rng() * 120)
      const hoursOffset = Math.floor(rng() * 23)
      const reviewedAt = new Date(anchorMs - daysAgo * DAY_MS - hoursOffset * HOUR_MS)

      // ~15% include a photo reused from the product's own images
      const includePhoto = productImages.length > 0 && rng() < 0.15
      const photoUrl = includePhoto ? productImages[i % productImages.length] : null
      const photos = photoUrl ? [photoUrl] : []

      const reviewId = `rev_demo_${String(reviewSeq).padStart(5, "0")}`
      const orderId = `ord_demo_${String(reviewSeq).padStart(5, "0")}`
      const orderLineId = `demo:line:${product.handle}:${reviewSeq}`

      reviews.push({
        id: reviewId,
        product_id: product.id,
        product_handle: product.handle,
        order_id: orderId,
        order_line_id: orderLineId,
        author_name: authorName,
        author_email: `demo-${reviewSeq}@example.invalid`,
        rating,
        title,
        body,
        photos: { items: photos },
        verified: true,
        source: null,
        source_url: null,
        order_ref: null,
        reviewed_at: reviewedAt,
        status: "approved",
        moderation_note: "Demo seed review",
        moderated_at: reviewedAt,
        is_demo: true,
        created_at: reviewedAt,
      })

      if (photoUrl) {
        photoSeq += 1
        reviewPhotos.push({
          id: `rph_demo_${String(photoSeq).padStart(5, "0")}`,
          review_id: reviewId,
          product_id: product.id,
          url: photoUrl,
          is_demo: true,
          created_at: reviewedAt,
        })
      }

      // Helpful votes on ~42% of reviews (1 to 8 votes each)
      if (rng() < 0.42) {
        const voteCount = randInt(rng, 1, 8)
        for (let v = 1; v <= voteCount; v += 1) {
          voteSeq += 1
          helpfulVotes.push({
            id: `rhv_demo_${String(voteSeq).padStart(5, "0")}`,
            review_id: reviewId,
            voter_hash: deterministicHash(`demo-voter:${reviewId}:${v}`),
            is_demo: true,
            created_at: reviewedAt,
          })
        }
      }
    }
  }

  // Order-line counters (is_demo = true) so 5 non-demo products across different types get `Bestseller`
  const nonDemoProducts = published.filter((p) => !p.demo)
  const bestsellerPreferred = [
    "wreath-ornament",
    "bookmug-mug",
    "blanket-blanket",
    "plaque-plaque",
    "anniv-canvas",
  ]
  const bestsellerTargets = []
  const seenTypes = new Set()
  for (const h of bestsellerPreferred) {
    const found = nonDemoProducts.find((p) => p.handle === h)
    if (found) {
      bestsellerTargets.push(found)
      seenTypes.add(found.product_type)
    }
  }
  for (const p of nonDemoProducts) {
    if (bestsellerTargets.length >= 5) break
    if (seenTypes.has(p.product_type)) continue
    bestsellerTargets.push(p)
    seenTypes.add(p.product_type)
  }

  const orderCounters = []
  const bestsellerOrderValues = [34, 27, 21, 16, 12]
  bestsellerTargets.forEach((product, idx) => {
    orderCounters.push({
      id: `poc_demo_${String(idx + 1).padStart(4, "0")}`,
      product_id: product.id,
      product_handle: product.handle,
      orders_30d: bestsellerOrderValues[idx % bestsellerOrderValues.length],
      is_demo: true,
      recorded_at: new Date(anchorMs - 2 * HOUR_MS),
    })
  })

  // Storefront add_to_cart events over the last 7 days (with a portion inside 24h for `In N carts`)
  // Pick ~10 products: the 5 bestsellers (for `In N carts`) + 6 non-bestseller products (for `Popular now` + `In N carts`)
  const bestsellerIds = new Set(bestsellerTargets.map((p) => p.id))
  const popularTargets = nonDemoProducts
    .filter((p) => !bestsellerIds.has(p.id) && !emptyHandles.has(p.handle))
    .slice(0, 6)

  const cartEventTargets = [
    ...bestsellerTargets.slice(0, 4).map((p, i) => ({
      product: p,
      recent24h: 5 + (i % 4), // 5..8 in last 24h (>= threshold 3)
      older7d: 4 + (i % 3),
    })),
    ...popularTargets.map((p, i) => ({
      product: p,
      recent24h: 4 + (i % 4), // 4..7 in last 24h (>= threshold 3)
      older7d: 3 + (i % 4), // total 7..11 in last 7d (>= popularMinCarts 5) -> Popular now!
    })),
  ]

  const events = []
  let eventSeq = 0

  for (const target of cartEventTargets) {
    const { product, recent24h, older7d } = target
    for (let s = 1; s <= recent24h; s += 1) {
      eventSeq += 1
      const minutesAgo = 15 + ((s * 97) % (22 * 60))
      events.push({
        id: `sfevt_demo_${String(eventSeq).padStart(5, "0")}`,
        event_name: "add_to_cart",
        product_id: product.id,
        product_handle: product.handle,
        session_hash: deterministicHash(`demo-cart-24h:${product.handle}:${s}`),
        path: `/${product.handle}-p${product.id}`,
        metadata: { source: "demo_seed" },
        is_bot: false,
        is_demo: true,
        occurred_at: new Date(now.getTime() - minutesAgo * 60 * 1000),
      })
    }
    for (let s = 1; s <= older7d; s += 1) {
      eventSeq += 1
      const hoursAgo = 30 + ((s * 19) % (5 * 24))
      events.push({
        id: `sfevt_demo_${String(eventSeq).padStart(5, "0")}`,
        event_name: "add_to_cart",
        product_id: product.id,
        product_handle: product.handle,
        session_hash: deterministicHash(`demo-cart-7d:${product.handle}:${s}`),
        path: `/${product.handle}-p${product.id}`,
        metadata: { source: "demo_seed" },
        is_bot: false,
        is_demo: true,
        occurred_at: new Date(now.getTime() - hoursAgo * HOUR_MS),
      })
    }
  }

  return {
    reviews,
    reviewPhotos,
    helpfulVotes,
    events,
    orderCounters,
  }
}

export async function fetchPublishedProducts(client) {
  const res = await client.query(`
    SELECT
      p.id,
      p.handle,
      p.title,
      p.thumbnail,
      t.product_type,
      COALESCE(d.demo, false) AS demo,
      COALESCE(
        (
          SELECT json_agg(img.url ORDER BY img.rank ASC)
          FROM image img
          WHERE img.product_id = p.id AND img.deleted_at IS NULL
        ),
        '[]'::json
      ) AS images
    FROM product p
    JOIN product_product_pod_pod_template pt
      ON pt.product_id = p.id AND pt.deleted_at IS NULL
    JOIN pod_template t
      ON t.id = pt.pod_template_id AND t.deleted_at IS NULL
    JOIN product_product_pod_pod_design pd
      ON pd.product_id = p.id AND pd.deleted_at IS NULL
    JOIN pod_design d
      ON d.id = pd.pod_design_id AND d.deleted_at IS NULL
    WHERE p.status = 'published'
      AND p.deleted_at IS NULL
    ORDER BY p.handle ASC
  `)
  return res.rows.map((row) => ({
    id: row.id,
    handle: row.handle,
    title: row.title,
    thumbnail: row.thumbnail || null,
    product_type: row.product_type,
    demo: Boolean(row.demo),
    images: Array.isArray(row.images) ? row.images : [],
  }))
}

export async function getDemoStatus(client) {
  const rows = []
  for (const table of DEMO_TABLES) {
    const existsRes = await client.query(`SELECT to_regclass($1) AS reg`, [`public.${table}`])
    if (!existsRes.rows[0]?.reg) {
      rows.push({ table, demo: 0, non_demo: 0, missing: true })
      continue
    }
    const countRes = await client.query(`
      SELECT
        COUNT(*) FILTER (WHERE is_demo = true)::int AS demo_count,
        COUNT(*) FILTER (WHERE is_demo = false)::int AS non_demo_count
      FROM "${table}"
      WHERE deleted_at IS NULL
    `)
    rows.push({
      table,
      demo: Number(countRes.rows[0]?.demo_count ?? 0),
      non_demo: Number(countRes.rows[0]?.non_demo_count ?? 0),
      missing: false,
    })
  }
  return rows
}

export async function clearDemoRows(client) {
  const deleted = {}
  await client.query("BEGIN")
  try {
    for (const table of DEMO_TABLES) {
      const existsRes = await client.query(`SELECT to_regclass($1) AS reg`, [`public.${table}`])
      if (!existsRes.rows[0]?.reg) {
        deleted[table] = 0
        continue
      }
      const delRes = await client.query(`DELETE FROM "${table}" WHERE is_demo = true`)
      deleted[table] = delRes.rowCount ?? 0
    }
    await client.query("COMMIT")
  } catch (err) {
    await client.query("ROLLBACK")
    throw err
  }
  return deleted
}

export async function insertDemoDataset(client, dataset) {
  await client.query("BEGIN")
  try {
    for (const table of DEMO_TABLES) {
      await client.query(`DELETE FROM "${table}" WHERE is_demo = true`)
    }

    for (const r of dataset.reviews) {
      await client.query(
        `
        INSERT INTO "pod_review" (
          id, product_id, product_handle, order_id, order_line_id,
          author_name, author_email, rating, title, body, photos,
          verified, source, source_url, order_ref, reviewed_at,
          status, moderation_note, moderated_at, is_demo,
          created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5,
          $6, $7, $8, $9, $10, $11::jsonb,
          $12, $13, $14, $15, $16,
          $17, $18, $19, true,
          $20, $20
        )
        `,
        [
          r.id,
          r.product_id,
          r.product_handle,
          r.order_id,
          r.order_line_id,
          r.author_name,
          r.author_email,
          r.rating,
          r.title,
          r.body,
          JSON.stringify(r.photos),
          r.verified,
          r.source,
          r.source_url,
          r.order_ref,
          r.reviewed_at,
          r.status,
          r.moderation_note,
          r.moderated_at,
          r.created_at,
        ]
      )
    }

    for (const p of dataset.reviewPhotos) {
      await client.query(
        `
        INSERT INTO "pod_review_photo" (
          id, review_id, product_id, url, is_demo, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, true, $5, $5)
        `,
        [p.id, p.review_id, p.product_id, p.url, p.created_at]
      )
    }

    for (const v of dataset.helpfulVotes) {
      await client.query(
        `
        INSERT INTO "pod_review_helpful_vote" (
          id, review_id, voter_hash, is_demo, created_at, updated_at
        ) VALUES ($1, $2, $3, true, $4, $4)
        `,
        [v.id, v.review_id, v.voter_hash, v.created_at]
      )
    }

    for (const e of dataset.events) {
      await client.query(
        `
        INSERT INTO "pod_storefront_event" (
          id, event_name, product_id, product_handle, session_hash,
          path, metadata, is_bot, is_demo, occurred_at, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, false, true, $8, $8, $8)
        `,
        [
          e.id,
          e.event_name,
          e.product_id,
          e.product_handle,
          e.session_hash,
          e.path,
          JSON.stringify(e.metadata),
          e.occurred_at,
        ]
      )
    }

    for (const c of dataset.orderCounters) {
      await client.query(
        `
        INSERT INTO "pod_product_order_counter" (
          id, product_id, product_handle, orders_30d, is_demo, recorded_at, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, true, $5, $5, $5)
        `,
        [c.id, c.product_id, c.product_handle, c.orders_30d, c.recorded_at]
      )
    }

    await client.query("COMMIT")
  } catch (err) {
    await client.query("ROLLBACK")
    throw err
  }
}

export async function refreshSearchAndStorefront(env, { demoDataFlag } = {}) {
  const childEnv = {
    ...process.env,
    ...env,
  }
  if (demoDataFlag !== undefined) {
    childEnv.DEMO_DATA = String(demoDataFlag)
  }

  const res = spawnSync("pnpm", ["--filter", "backend", "run", "search:reindex"], {
    cwd: ROOT_DIR,
    shell: process.platform === "win32",
    env: childEnv,
    stdio: "inherit",
  })
  if (res.status !== 0) {
    throw new Error(`search:reindex exited with status ${res.status ?? 1}`)
  }

  // Best-effort storefront cache revalidation when storefront is running locally
  const storefrontUrl = (env.STOREFRONT_URL || "http://localhost:58000").replace(/\/+$/, "")
  const revalidateSecret = (env.REVALIDATE_SECRET || "").trim()
  if (revalidateSecret) {
    try {
      const resp = await fetch(`${storefrontUrl}/api/revalidate`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-revalidate-secret": revalidateSecret,
        },
        body: JSON.stringify({
          tags: ["catalog", "listings", "products", "reviews", "home"],
        }),
        signal: AbortSignal.timeout(4000),
      })
      if (resp.ok) {
        console.log("REVALIDATE: storefront tags refreshed")
      }
    } catch {
      // Storefront may not be running; ignore gracefully
    }
  }
}

export function formatDemoStatusTable(rows) {
  const lines = ["table                       | demo | non_demo", "----------------------------+------+---------"]
  let totalDemo = 0
  let totalNonDemo = 0
  for (const r of rows) {
    totalDemo += r.demo
    totalNonDemo += r.non_demo
    lines.push(
      `${r.table.padEnd(27)} | ${String(r.demo).padStart(4)} | ${String(r.non_demo).padStart(8)}`
    )
  }
  lines.push("----------------------------+------+---------")
  lines.push(
    `${"TOTAL".padEnd(27)} | ${String(totalDemo).padStart(4)} | ${String(totalNonDemo).padStart(8)}`
  )
  return lines.join("\n")
}
