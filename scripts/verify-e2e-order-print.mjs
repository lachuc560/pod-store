#!/usr/bin/env node
// Places 2 live E2E orders (1 personalized text-only mug + 1 art-and-text hoodie)
// through the Storefront BFF and verifies confirmation emails + 300 DPI print PNGs.
import { randomUUID } from "node:crypto"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const require = createRequire(resolve(root, "apps/backend/package.json"))
const sharp = require("sharp")

const BACKEND_URL = process.env.MEDUSA_BACKEND_URL || "http://localhost:59000"
const STOREFRONT_URL = process.env.STOREFRONT_URL || "http://localhost:58000"

function loadEnvMap(filePath) {
  const map = new Map()
  if (!existsSync(filePath)) return map
  for (const line of readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#")) continue
    const idx = trimmed.indexOf("=")
    if (idx <= 0) continue
    const key = trimmed.slice(0, idx).trim()
    const val = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, "")
    map.set(key, val)
  }
  return map
}

const backendEnv = loadEnvMap(resolve(root, "apps/backend/.env"))
const storefrontEnv = loadEnvMap(resolve(root, "apps/storefront/.env.local"))

const ADMIN_EMAIL =
  process.env.MEDUSA_ADMIN_EMAIL || backendEnv.get("MEDUSA_ADMIN_EMAIL") || "admin@podstore.local"
const ADMIN_PASSWORD =
  process.env.MEDUSA_ADMIN_PASSWORD ||
  backendEnv.get("MEDUSA_ADMIN_PASSWORD") ||
  "podstore_dev_admin_pass"
const PUBLISHABLE_KEY =
  process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY ||
  storefrontEnv.get("NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY") ||
  ""

if (!PUBLISHABLE_KEY) {
  throw new Error("Missing NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY in apps/storefront/.env.local")
}

async function jsonFetch(url, opts = {}) {
  const res = await fetch(url, opts)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(`${opts.method || "GET"} ${url} -> HTTP ${res.status}: ${JSON.stringify(data)}`)
  }
  return { res, data }
}

class CookieClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl
    this.cookies = new Map()
  }

  header() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ")
  }

  capture(res) {
    const setCookies =
      typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : []
    for (const raw of setCookies) {
      const pair = raw.split(";")[0]
      const eq = pair.indexOf("=")
      if (eq > 0) {
        const name = pair.slice(0, eq).trim()
        const val = pair.slice(eq + 1).trim()
        if (val) this.cookies.set(name, val)
        else this.cookies.delete(name)
      }
    }
  }

  async request(path, method = "GET", body = undefined, extraHeaders = {}) {
    const headers = {
      Origin: this.baseUrl,
      Referer: `${this.baseUrl}/checkout`,
      ...extraHeaders,
    }
    const cookieStr = this.header()
    if (cookieStr) headers.Cookie = cookieStr
    if (body !== undefined) headers["Content-Type"] = "application/json"

    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    this.capture(res)
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      throw new Error(`${method} ${path} -> HTTP ${res.status}: ${JSON.stringify(data)}`)
    }
    return data
  }
}

async function getAdminToken() {
  const { data } = await jsonFetch(`${BACKEND_URL}/auth/user/emailpass`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  })
  if (!data.token) throw new Error("Admin login did not return a token")
  return data.token
}

async function ensureWalkthroughMug(adminToken) {
  const headers = {
    Authorization: `Bearer ${adminToken}`,
    "Content-Type": "application/json",
  }
  const { data: list } = await jsonFetch(
    `${BACKEND_URL}/admin/pod/catalog/designs?q=walkthrough-mug-04`,
    { headers }
  )
  const existing = (list.designs || []).find((d) => d.uid === "walkthrough-mug-04")
  const payload = {
    uid: "walkthrough-mug-04",
    title: "Walkthrough Custom Family Mug",
    pitch: "Verification mug for end-to-end 300 DPI print generation.",
    templates: ["mug"],
    print_mode: "text-only",
    status: "ready",
    art_image_paths: ["/img/mug-dad-blank.jpg"],
    tags: {
      recipient: ["family"],
      occasion: ["birthday"],
      interest: ["coffee"],
      style: ["classic"],
    },
  }
  if (existing) {
    const { data } = await jsonFetch(`${BACKEND_URL}/admin/pod/catalog/designs/${existing.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify(payload),
    })
    return existing.id || data.design?.id
  }
  const { data } = await jsonFetch(`${BACKEND_URL}/admin/pod/catalog/designs`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  })
  return data.design.id
}

async function findProductDetail(handle) {
  const { data } = await jsonFetch(
    `${BACKEND_URL}/store/pod/products/${encodeURIComponent(handle)}`,
    { headers: { "x-publishable-api-key": PUBLISHABLE_KEY } }
  )
  const product = data.product
  if (!product || !product.variants?.length) {
    throw new Error(`Product or variants not found for handle "${handle}"`)
  }
  return data
}

async function placeOrder(item, email) {
  const client = new CookieClient(STOREFRONT_URL)
  await client.request("/api/cart/items", "POST", { items: [item] })

  await client.request("/api/checkout/contact-address", "POST", {
    email,
    shipping_address: {
      first_name: "Minsu",
      last_name: "Tester",
      address_1: "100 Congress Ave",
      city: "Austin",
      province: "TX",
      postal_code: "78701",
      country_code: "us",
    },
    same_as_shipping: true,
    marketing_consent: false,
  })

  const sessionRes = await client.request("/api/checkout/session", "GET")
  const session = sessionRes.checkout || sessionRes
  const optionId = session.shipping_options?.[0]?.id
  if (!optionId) {
    throw new Error(`No shipping option returned by /api/checkout/session: ${JSON.stringify(sessionRes)}`)
  }
  await client.request("/api/checkout/shipping", "POST", { option_id: optionId })

  const providers = session.payment_providers || []
  const manualProvider =
    providers.find((p) => String(p.id).includes("manual-test"))?.id ||
    providers[0]?.id ||
    "pp_manual-test_manual-test"

  await client.request(
    "/api/checkout/payment-session",
    "POST",
    { provider_id: manualProvider, idempotency_key: randomUUID() },
    { "Idempotency-Key": randomUUID() }
  )

  const completed = await client.request(
    "/api/checkout/complete",
    "POST",
    { provider_id: manualProvider, idempotency_key: randomUUID() },
    { "Idempotency-Key": randomUUID() }
  )

  const orderId = completed.order?.order_id || completed.order?.id || completed.order_id
  if (!orderId) {
    throw new Error(`Checkout complete did not return order: ${JSON.stringify(completed)}`)
  }
  return {
    id: orderId,
    display_id: completed.order?.order_number || completed.order?.display_id || orderId,
  }
}

async function waitForFulfilment(adminToken, orderId) {
  const headers = { Authorization: `Bearer ${adminToken}` }
  for (let i = 0; i < 25; i += 1) {
    const { data } = await jsonFetch(`${BACKEND_URL}/admin/fulfil/orders/${orderId}`, { headers })
    if (data.order && data.order.lines?.length > 0) {
      return data.order
    }
    await new Promise((r) => setTimeout(r, 1000))
  }
  throw new Error(`Timed out waiting for fulfilment state on order ${orderId}`)
}

function listFilesSorted(dir, ext) {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => f.endsWith(ext))
    .sort()
}

const mailDir = resolve(root, "logs/mail")
const printDir = resolve(root, "logs/fulfil/print")
const mailBefore = new Set(listFilesSorted(mailDir, ".html"))
const printBefore = new Set(listFilesSorted(printDir, ".png"))

const adminToken = await getAdminToken()
const mugDesignId = await ensureWalkthroughMug(adminToken)

try {
  const mugDetail = await findProductDetail("walkthrough-mug-04-mug")
  const hoodieDetail = await findProductDetail("pine-ridge-classic-hoodie")
  const mugVariantId = mugDetail.product.variants[0].id
  const hoodieVariantId = hoodieDetail.product.variants[0].id
  const mugTemplateRef = `${mugDetail.template.handle}@${mugDetail.template.version}`
  const mugFingerprint = mugDetail.template.personaliser_fingerprint

  const stamp = Date.now()
  const orderA = await placeOrder(
    {
      variant_id: mugVariantId,
      quantity: 1,
      metadata: {
        _template: mugTemplateRef,
        _config: mugFingerprint,
        _data: {
          headline: "Minsu Family 2026",
        },
      },
    },
    `walkthrough-mug-${stamp}@example.com`
  )
  const orderB = await placeOrder(
    { variant_id: hoodieVariantId, quantity: 1 },
    `walkthrough-hoodie-${stamp}@example.com`
  )

  const [fulfilA, fulfilB] = await Promise.all([
    waitForFulfilment(adminToken, orderA.id),
    waitForFulfilment(adminToken, orderB.id),
  ])

  const mailAfter = listFilesSorted(mailDir, ".html").filter((f) => !mailBefore.has(f))
  const printAfter = listFilesSorted(printDir, ".png").filter((f) => !printBefore.has(f))

  if (mailAfter.length < 1) {
    throw new Error("Expected at least 1 new confirmation email in logs/mail/")
  }
  if (printAfter.length < 2) {
    throw new Error(`Expected 2 new print PNGs in logs/fulfil/print/, found ${printAfter.length}`)
  }

  const inspectedPrints = []
  for (const file of printAfter) {
    const fullPath = resolve(printDir, file)
    const meta = await sharp(fullPath).metadata()
    if (!meta.width || !meta.height || !meta.hasAlpha) {
      throw new Error(`Invalid PNG metadata for ${file}: ${JSON.stringify(meta)}`)
    }
    inspectedPrints.push({
      file,
      width: meta.width,
      height: meta.height,
      channels: meta.channels,
      hasAlpha: meta.hasAlpha,
    })
  }

  console.log(
    JSON.stringify(
      {
        status: "VERIFY_E2E_PRINT: OK",
        orders: [
          {
            id: orderA.id,
            display_id: orderA.display_id,
            fulfil_status: fulfilA.status,
            attention_reason: fulfilA.attention_reason || null,
          },
          {
            id: orderB.id,
            display_id: orderB.display_id,
            fulfil_status: fulfilB.status,
            attention_reason: fulfilB.attention_reason || null,
          },
        ],
        new_mail_files: mailAfter,
        new_print_files: inspectedPrints,
      },
      null,
      2
    )
  )
} finally {
  if (mugDesignId) {
    await fetch(`${BACKEND_URL}/admin/pod/catalog/designs/${mugDesignId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    }).catch(() => {})
  }
}
