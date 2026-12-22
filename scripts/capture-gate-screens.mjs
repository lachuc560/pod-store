#!/usr/bin/env node
// Captures T03 and T04 verification screenshots required by scripts/gate.sh
// on clean CI checkouts where handover screenshots are not present.
import { mkdirSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const require = createRequire(resolve(root, "apps/storefront/package.json"))
const { chromium } = require("@playwright/test")

const base = process.env.STOREFRONT_URL || "http://localhost:58000"
const t03Dir = resolve(root, "docs/screens/T03")
const t04Dir = resolve(root, "docs/screens/T04")

mkdirSync(t03Dir, { recursive: true })
mkdirSync(t04Dir, { recursive: true })

async function shot(page, path, outFile, width = 1280) {
  await page.setViewportSize({ width, height: 800 })
  await page.goto(`${base}${path}`, { waitUntil: "networkidle", timeout: 45_000 })
  await page.screenshot({ path: outFile, fullPage: false })
}

const browser = await chromium.launch()
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const page = await ctx.newPage()

  await shot(page, "/", resolve(t03Dir, "home-1280.png"), 1280)
  await shot(page, "/", resolve(t03Dir, "home-390.png"), 390)
  await shot(page, "/shop/mug", resolve(t03Dir, "shop-mug-1280.png"), 1280)
  await shot(page, "/shop/mug", resolve(t03Dir, "shop-mug-390.png"), 390)
  await shot(page, "/search?q=mom", resolve(t03Dir, "search-1280.png"), 1280)
  await shot(page, "/dev/ui", resolve(t03Dir, "dev-ui-1280.png"), 1280)

  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto(`${base}/shop/ornament`, { waitUntil: "networkidle", timeout: 45_000 })
  let productHref = await page.locator('[data-testid="product-card"] a').first().getAttribute("href")
  if (!productHref) {
    await page.goto(`${base}/shop/mug`, { waitUntil: "networkidle", timeout: 45_000 })
    productHref = await page.locator('[data-testid="product-card"] a').first().getAttribute("href")
  }
  if (!productHref) {
    throw new Error("Could not find any product link for T04 screenshots")
  }

  await shot(page, productHref, resolve(t04Dir, "product-1280.png"), 1280)
  await shot(page, productHref, resolve(t04Dir, "product-390.png"), 390)

  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto(`${base}${productHref}`, { waitUntil: "networkidle", timeout: 45_000 })
  const firstInput = page.locator('pod-personalizer input[type="text"], pod-personalizer textarea').first()
  if ((await firstInput.count()) > 0) {
    await firstInput.fill("Sample Family 2026")
  }
  await page.screenshot({ path: resolve(t04Dir, "product-personalized-1280.png"), fullPage: false })

  await shot(page, "/cart", resolve(t04Dir, "cart-1280.png"), 1280)
  await shot(page, "/cart", resolve(t04Dir, "cart-390.png"), 390)
  await shot(page, "/checkout", resolve(t04Dir, "checkout-1280.png"), 1280)

  await ctx.close()
  console.log("CAPTURE_GATE_SCREENS: OK (T03=6, T04=6)")
} finally {
  await browser.close()
}
