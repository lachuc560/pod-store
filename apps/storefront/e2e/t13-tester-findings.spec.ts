import { existsSync, readdirSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { expect, test, type Page } from "@playwright/test"
import { formatOrderDate } from "@pod-store/personalizer"

const REPO_ROOT = resolve(process.cwd(), "../..")
const DATA_DIR = resolve(REPO_ROOT, "data")
const MAIL_LOG_DIR = resolve(REPO_ROOT, "logs/mail")
const FULFIL_LOG_DIR = resolve(REPO_ROOT, "logs/fulfil")
const BASE_URL = process.env.STOREFRONT_URL || "http://localhost:58000"

interface CategoryTypeDef {
  type: string
  name: string
  slug: string
}

interface CategoriesFile {
  groups: Array<{
    name: string
    slug: string
    types: CategoryTypeDef[]
  }>
}

interface SiteJsonFile {
  timezone?: { value?: string; placeholder?: boolean }
}


function loadCategories(): CategoriesFile {
  return JSON.parse(readFileSync(resolve(DATA_DIR, "categories.json"), "utf8")) as CategoriesFile
}

function loadStoreTimezone(): string {
  const site = JSON.parse(readFileSync(resolve(DATA_DIR, "site.json"), "utf8")) as SiteJsonFile
  return site.timezone?.value || "America/Chicago"
}

function parseMoney(raw: string | null | undefined): number {
  const text = (raw || "").trim()
  if (/^free$/i.test(text)) return 0
  const m = text.match(/-?\$?\s*([0-9]+(?:,[0-9]{3})*(?:\.[0-9]{1,2})?)/)
  if (!m) {
    throw new Error(`Could not parse money value from "${text}"`)
  }
  const num = Number.parseFloat(m[1].replace(/,/g, ""))
  return text.startsWith("-") ? -num : num
}

function readLatestOrderMailHtml(displayId: string): string | null {
  if (!existsSync(MAIL_LOG_DIR)) return null
  const suffix = `-order-${displayId}.html`
  const files = readdirSync(MAIL_LOG_DIR)
    .filter((f) => f.endsWith(suffix))
    .sort()
  if (files.length === 0) return null
  return readFileSync(resolve(MAIL_LOG_DIR, files[files.length - 1]), "utf8")
}

function findFulfilDryRunFiles(displayId: string): string[] {
  if (!existsSync(FULFIL_LOG_DIR)) return []
  const prefix = `${displayId}-`
  return readdirSync(FULFIL_LOG_DIR).filter((f) => f.startsWith(prefix) && f.endsWith(".json"))
}

function stripScriptsStylesAndInputPlaceholders(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/(<(?:input|textarea)\b[^>]*?)\s+placeholder=(?:"[^"]*"|'[^']*')/gi, "$1")
}

async function firstProductHref(page: Page, shopPath: string): Promise<string> {
  await page.goto(shopPath, { waitUntil: "networkidle" })
  const href = await page.locator('[data-testid="product-card"] a').first().getAttribute("href")
  expect(href, `Expected at least one product on ${shopPath}`).toBeTruthy()
  return href!
}

async function addPersonalisedProductToCart(
  page: Page,
  shopPath: string,
  customText: string,
  quantity: number
): Promise<void> {
  const href = await firstProductHref(page, shopPath)
  await page.goto(href, { waitUntil: "networkidle" })
  await expect(page.locator("pod-personalizer")).toBeVisible()

  const inputs = page.locator("pod-personalizer input[data-input]:visible")
  const count = await inputs.count()
  expect(count).toBeGreaterThanOrEqual(1)
  for (let i = 0; i < count; i += 1) {
    const inp = inputs.nth(i)
    const maxAttr = await inp.getAttribute("maxlength")
    const maxLen = maxAttr ? Number.parseInt(maxAttr, 10) : 16
    const val = i === 0 ? customText.slice(0, maxLen) : "2026".slice(0, maxLen)
    await inp.fill(val)
  }

  for (let q = 1; q < quantity; q += 1) {
    await page.getByRole("button", { name: /increase quantity/i }).click()
  }
  await expect(page.getByTestId("product-quantity")).toHaveText(String(quantity))
  await page.getByTestId("add-to-cart").click()
  await expect(page.getByTestId("cart-drawer")).toBeVisible({ timeout: 20_000 })
}

async function addApparelToCart(page: Page, shopPath: string, quantity: number): Promise<void> {
  const href = await firstProductHref(page, shopPath)
  await page.goto(href, { waitUntil: "networkidle" })
  await expect(page.locator("pod-personalizer")).toHaveCount(0)

  const sizeGroup = page.getByTestId("option-group-size")
  if ((await sizeGroup.count()) > 0) {
    await sizeGroup.getByRole("radio", { name: /^L\b/ }).first().click()
  }
  for (let q = 1; q < quantity; q += 1) {
    await page.getByRole("button", { name: /increase quantity/i }).click()
  }
  await expect(page.getByTestId("product-quantity")).toHaveText(String(quantity))
  await page.getByTestId("add-to-cart").click()
  await expect(page.getByTestId("cart-drawer")).toBeVisible({ timeout: 20_000 })
}


test.describe.serial("T13 Tester Findings Regression Suite", () => {
  test("Items 1, 8, 9: qty 2 personalized + qty 3 apparel totals match across cart, checkout, confirmation, email; store timezone; no placeholder copy", async ({
    page,
  }) => {
    test.setTimeout(90_000)
    await page.setViewportSize({ width: 1280, height: 844 })
    const shopperEmail = `t13-item1-${Date.now()}@example.com`
    const storeTz = loadStoreTimezone()

    // 1. Add qty 2 personalised mug and qty 3 apparel hoodie
    await addPersonalisedProductToCart(page, "/shop/mug", "Alex & Sam", 2)
    await addApparelToCart(page, "/shop/hoodie", 3)

    // 2. Verify /cart math: sum(line totals) === subtotal
    await page.getByTestId("drawer-view-cart").click()
    await page.waitForURL("**/cart")
    const cartRows = page.getByTestId("cart-line-item")
    await expect(cartRows).toHaveCount(2)
    const cartLinePrices: number[] = []
    for (let i = 0; i < 2; i += 1) {
      const text = await cartRows.nth(i).locator('[class*="linePrice"]').first().innerText()
      cartLinePrices.push(parseMoney(text))
    }
    const cartSubtotal = parseMoney(await page.getByTestId("cart-subtotal").innerText())
    const cartLineSum = Number((cartLinePrices[0] + cartLinePrices[1]).toFixed(2))
    expect(cartLineSum, "Cart line totals must add up to cart subtotal").toBeCloseTo(cartSubtotal, 2)

    // 3. Proceed to /checkout and complete address + shipping + manual-test
    await page.getByTestId("proceed-to-checkout").click()
    await page.waitForURL("**/checkout")

    await page.getByTestId("checkout-email").fill(shopperEmail)
    await page.getByTestId("checkout-first-name").fill("Morgan")
    await page.getByTestId("checkout-last-name").fill("Reed")
    await page.getByTestId("checkout-address1").fill("410 Congress Ave")
    await page.getByTestId("checkout-city").fill("Austin")
    await page.getByTestId("checkout-state").click()
    await page.getByRole("option", { name: "Texas" }).click()
    await page.getByTestId("checkout-postal").fill("78701")
    await page.getByTestId("step1-continue").click()
    await expect(page.getByTestId("shipping-option-card").first()).toBeVisible()
    await page.getByTestId("step2-continue").click()
    await expect(page.getByTestId("payment-provider-manual-test")).toBeVisible()

    // Verify checkout summary math
    const summaryItems = page.locator('[data-testid="checkout-summary-body-desktop"] [data-testid="checkout-summary-item"]')
    await expect(summaryItems).toHaveCount(2)
    const checkoutLinePrices: number[] = []
    for (let i = 0; i < 2; i += 1) {
      const priceText = await summaryItems
        .nth(i)
        .getByTestId("checkout-summary-item-price")
        .innerText()
      checkoutLinePrices.push(parseMoney(priceText))
    }
    const checkoutSubtotal = parseMoney(await page.getByTestId("summary-subtotal-desktop").innerText())
    const checkoutShipping = parseMoney(await page.getByTestId("summary-shipping-desktop").innerText())
    const checkoutTax = parseMoney(await page.getByTestId("summary-tax-desktop").innerText())
    const checkoutTotal = parseMoney(await page.getByTestId("summary-total-desktop").innerText())

    expect(checkoutLinePrices[0] + checkoutLinePrices[1]).toBeCloseTo(checkoutSubtotal, 2)
    expect(checkoutSubtotal).toBeCloseTo(cartSubtotal, 2)
    expect(checkoutSubtotal + checkoutShipping + checkoutTax).toBeCloseTo(checkoutTotal, 2)

    // Place order
    const placedBeforeIso = new Date().toISOString()
    await page.getByTestId("place-order-btn").click()
    await page.waitForURL("**/order/order_*", { timeout: 30_000 })
    await expect(page.getByTestId("order-confirmation-page")).toBeVisible()

    // Verify confirmation page math
    const confRows = page.getByTestId("confirmation-line-item")
    await expect(confRows).toHaveCount(2)
    const confLinePrices: number[] = []
    for (let i = 0; i < 2; i += 1) {
      const priceText = await confRows.nth(i).locator('[class*="itemTotal"]').first().innerText()
      confLinePrices.push(parseMoney(priceText))
    }
    const confSubtotal = parseMoney(await page.getByTestId("confirmation-total-subtotal").innerText())
    const confShipping = parseMoney(await page.getByTestId("confirmation-total-shipping").innerText())
    const confTax = parseMoney(await page.getByTestId("confirmation-total-tax").innerText())
    const confTotal = parseMoney(await page.getByTestId("confirmation-total-total").innerText())

    expect(confLinePrices[0] + confLinePrices[1]).toBeCloseTo(confSubtotal, 2)
    expect(confSubtotal).toBeCloseTo(checkoutSubtotal, 2)
    expect(confShipping).toBeCloseTo(checkoutShipping, 2)
    expect(confTax).toBeCloseTo(checkoutTax, 2)
    expect(confSubtotal + confShipping + confTax).toBeCloseTo(confTotal, 2)
    expect(confTotal).toBeCloseTo(checkoutTotal, 2)

    // Verify Item 9 on confirmation page: never "placeholder"
    const confHtml = stripScriptsStylesAndInputPlaceholders(await page.content())
    expect(confHtml.toLowerCase()).not.toContain("placeholder")

    // Verify Item 8: order date formatted in store timezone
    const expectedDate = formatOrderDate(placedBeforeIso, storeTz)
    const confPageText = await page.getByTestId("order-confirmation-page").innerText()
    expect(confPageText).toContain(expectedDate)

    // Extract display order number for email, fulfilment, and track-order checks
    const orderNumText = await page.getByTestId("confirmation-order-number").innerText()
    const numMatch = orderNumText.match(/#?(\d+)/)
    expect(numMatch, `Could not parse order number from "${orderNumText}"`).toBeTruthy()
    const displayId = numMatch![1]

    // Verify confirmation email in logs/mail/
    let mailHtml: string | null = null
    for (let attempt = 0; attempt < 20; attempt += 1) {
      mailHtml = readLatestOrderMailHtml(displayId)
      if (mailHtml) break
      await page.waitForTimeout(300)
    }
    expect(mailHtml, `Expected confirmation email for order ${displayId} in logs/mail/`).toBeTruthy()
    expect(mailHtml!).toContain(`$${confSubtotal.toFixed(2)}`)
    expect(mailHtml!).toContain(`$${confTotal.toFixed(2)}`)
    expect(mailHtml!).toContain(expectedDate)
    expect(stripScriptsStylesAndInputPlaceholders(mailHtml!).toLowerCase()).not.toContain("placeholder")
    for (const lineAmt of confLinePrices) {
      expect(mailHtml!).toContain(`$${lineAmt.toFixed(2)}`)
    }

    // Check /track-order shows the store-timezone date
    await page.goto("/track-order", { waitUntil: "networkidle" })
    await page.getByTestId("track-order-number").fill(displayId)
    await page.getByTestId("track-email").fill(shopperEmail)
    await page.getByTestId("track-submit").click()
    await expect(page.getByTestId("track-result")).toBeVisible()
    await expect(page.getByTestId("track-result")).toContainText(expectedDate)
  })

  test("Items 3, 5, 10: 375x812 phone checkout focuses step headings at viewport top, sanitizes internal complete errors with reference id, then places manual-test order to dry-run fulfillment and In production", async ({
    page,
    playwright,
  }) => {
    test.setTimeout(90_000)
    await page.setViewportSize({ width: 375, height: 812 })
    const shopperEmail = `t13-phone-flow-${Date.now()}@example.com`
    const storeTz = loadStoreTimezone()

    // Item 3 API check: calling complete without a cart returns plain wording, never internal text
    const ctx = await playwright.request.newContext({
      baseURL: BASE_URL,
      extraHTTPHeaders: { Origin: BASE_URL },
    })
    try {
      const noCartRes = await ctx.post("/api/checkout/complete", { data: {} })
      expect(noCartRes.status()).toBe(400)
      const noCartJson = (await noCartRes.json()) as { error?: string }
      expect(noCartJson.error).toBeTruthy()
      expect(noCartJson.error!.toLowerCase()).not.toMatch(/stack|sql|medusa|metadata|_qty_break/)
    } finally {
      await ctx.dispose()
    }

    // Buy Pine Ridge hoodie (verified print art) on 375x812 phone
    await addApparelToCart(page, "/shop/hoodie", 1)
    await page.getByTestId("drawer-checkout").click()
    await page.waitForURL("**/checkout")

    await page.getByTestId("checkout-email").fill(shopperEmail)
    await page.getByTestId("checkout-first-name").fill("Jordan")
    await page.getByTestId("checkout-last-name").fill("Lane")
    await page.getByTestId("checkout-address1").fill("410 Congress Ave")
    await page.getByTestId("checkout-city").fill("Austin")
    await page.getByTestId("checkout-state").click()
    await page.getByRole("option", { name: "Texas" }).click()
    await page.getByTestId("checkout-postal").fill("78701")

    // Item 5: Step 1 -> Step 2 moves focus and viewport top to #step-2-heading
    await page.getByTestId("step1-continue").click()
    await expect(page.getByTestId("shipping-option-card").first()).toBeVisible()
    await page.waitForTimeout(150)
    const step2State = await page.evaluate(() => {
      const active = document.activeElement as HTMLElement | null
      const heading = document.getElementById("step-2-heading")
      const r = heading?.getBoundingClientRect()
      return {
        activeId: active?.id || "",
        activeTag: active?.tagName || "",
        top: r ? Math.round(r.top) : -999,
      }
    })
    expect(step2State.activeTag).not.toBe("BODY")
    expect(step2State.activeId).toBe("step-2-heading")
    expect(step2State.top).toBeGreaterThanOrEqual(0)
    expect(step2State.top).toBeLessThanOrEqual(64)

    // Item 5: Step 2 -> Step 3 moves focus and viewport top to #step-3-heading
    await page.getByTestId("step2-continue").click()
    // Saving delivery and opening the payment are two server calls; a busy machine can need over 10 s.
    await expect(page.getByTestId("payment-provider-manual-test")).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(150)
    const step3State = await page.evaluate(() => {
      const active = document.activeElement as HTMLElement | null
      const heading = document.getElementById("step-3-heading")
      const r = heading?.getBoundingClientRect()
      return {
        activeId: active?.id || "",
        activeTag: active?.tagName || "",
        top: r ? Math.round(r.top) : -999,
      }
    })
    expect(step3State.activeTag).not.toBe("BODY")
    expect(step3State.activeId).toBe("step-3-heading")
    expect(step3State.top).toBeGreaterThanOrEqual(0)
    expect(step3State.top).toBeLessThanOrEqual(64)

    // Item 3: Forced backend failure shows generic message + reference id, never internal error text
    await page.route("**/api/checkout/complete", async (route) => {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({
          error:
            "We could not finish your order. Try again: you will not be charged twice. If this keeps happening, contact support.",
          reference_id: "CHK-T13TEST1",
        }),
      })
    })
    await page.getByTestId("place-order-btn").click()
    const alert = page.getByTestId("checkout-place-error")
    await expect(alert).toBeVisible()
    await expect(alert).toContainText(
      "We could not finish your order. Try again: you will not be charged twice. If this keeps happening, contact support."
    )
    await expect(alert).toContainText("CHK-T13TEST1")
    await expect(alert).not.toContainText(/metadata|unexpected|stack|exception/i)

    // Item 10: Remove mock and place the real order -> dry-run fulfilment payload + /track-order "In production"
    await page.unroute("**/api/checkout/complete")
    const placedBeforeIso = new Date().toISOString()
    await page.getByTestId("place-order-btn").click()
    await page.waitForURL("**/order/order_*", { timeout: 30_000 })
    await expect(page.getByTestId("order-confirmation-page")).toBeVisible()

    const orderNumText = await page.getByTestId("confirmation-order-number").innerText()
    const numMatch = orderNumText.match(/#?(\d+)/)
    expect(numMatch, `Could not parse order number from "${orderNumText}"`).toBeTruthy()
    const displayId = numMatch![1]

    let fulfilFiles: string[] = []
    for (let attempt = 0; attempt < 30; attempt += 1) {
      fulfilFiles = findFulfilDryRunFiles(displayId)
      if (fulfilFiles.length > 0) break
      await page.waitForTimeout(300)
    }
    expect(
      fulfilFiles.length,
      `Expected dry-run fulfillment payload JSON for order ${displayId} in logs/fulfil/`
    ).toBeGreaterThan(0)
    const dryRunPayload = JSON.parse(readFileSync(resolve(FULFIL_LOG_DIR, fulfilFiles[0]), "utf8")) as Record<
      string,
      unknown
    >
    expect(dryRunPayload.dry_run).toBe(true)

    const expectedDate = formatOrderDate(placedBeforeIso, storeTz)
    await page.goto("/track-order", { waitUntil: "networkidle" })
    await page.getByTestId("track-order-number").fill(displayId)
    await page.getByTestId("track-email").fill(shopperEmail)
    await page.getByTestId("track-submit").click()
    await expect(page.getByTestId("track-result")).toBeVisible()
    await expect(page.getByTestId("track-result")).toContainText(/in production/i)
    await expect(page.getByTestId("track-result")).toContainText(expectedDate)
  })

  test("Items 4 & 12: 375x812 phone product page breadcrumb is 1 line with no 50px gap, and Add to cart missing-field focus reveals label, input, and error below sticky preview", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 })
    const mugHref = await firstProductHref(page, "/shop/mug")
    await page.goto(mugHref, { waitUntil: "networkidle" })
    await expect(page.locator("pod-personalizer")).toBeVisible()

    // Item 12: single-line breadcrumb (<= 44px) and tight gap (< 28px) before "Live preview"
    const layoutMetrics = await page.evaluate(() => {
      const bcNav = document.querySelector('nav[aria-label="Breadcrumb"]') as HTMLElement | null
      const liveLabel = document.querySelector('[data-testid="live-preview-label"]') as HTMLElement | null
      const bcRect = bcNav?.getBoundingClientRect()
      const labelRect = liveLabel?.getBoundingClientRect()
      return {
        bcHeight: bcRect ? Math.round(bcRect.height) : -1,
        bcBottom: bcRect ? Math.round(bcRect.bottom) : -1,
        labelTop: labelRect ? Math.round(labelRect.top) : -1,
        gap: bcRect && labelRect ? Math.round(labelRect.top - bcRect.bottom) : -1,
      }
    })
    expect(layoutMetrics.bcHeight, "Breadcrumb should stay on one line on 375px phone").toBeGreaterThan(0)
    expect(layoutMetrics.bcHeight, "Breadcrumb height must be <= 44px (single line)").toBeLessThanOrEqual(44)
    expect(layoutMetrics.gap, "Gap between breadcrumb and Live preview must be <= 28px").toBeLessThanOrEqual(28)
    expect(layoutMetrics.gap).toBeGreaterThanOrEqual(0)

    // Item 4: click Add to cart without filling required personalisation field
    const addBtn = page.getByTestId("add-to-cart")
    await addBtn.scrollIntoViewIfNeeded()
    await addBtn.click()
    await page.waitForTimeout(200)

    const focusBoxes = await page.evaluate(() => {
      const sticky = document.querySelector(".pod-pz__stage-col") as HTMLElement | null
      const active = document.activeElement as HTMLElement | null
      const fieldLi =
        (active?.closest(".pod-pz-field") as HTMLElement | null) ||
        (document.querySelector('.pod-pz-field:has([aria-invalid="true"])') as HTMLElement | null) ||
        (document.querySelector(".pod-pz-field") as HTMLElement | null)
      const label = fieldLi?.querySelector("label") as HTMLElement | null
      const input = fieldLi?.querySelector("input, textarea") as HTMLElement | null
      const err = fieldLi?.querySelector(".pod-pz-field__error, [role='alert'], [data-error]") as HTMLElement | null
      const rect = (el: HTMLElement | null) => {
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height) }
      }
      return {
        sticky: rect(sticky),
        label: rect(label),
        input: rect(input),
        err: rect(err),
        activeTag: active?.tagName || "",
      }
    })

    expect(focusBoxes.sticky, "Sticky preview must be rendered").not.toBeNull()
    expect(focusBoxes.label, "Error field label must exist").not.toBeNull()
    expect(focusBoxes.input, "Error field input must exist").not.toBeNull()
    expect(focusBoxes.err, "Error message must be visible").not.toBeNull()
    expect(focusBoxes.activeTag).toBe("INPUT")

    // Label, input, and error message must all sit BELOW the sticky preview bottom and INSIDE the 812px viewport
    expect(focusBoxes.label!.top).toBeGreaterThanOrEqual(focusBoxes.sticky!.bottom - 1)
    expect(focusBoxes.input!.top).toBeGreaterThanOrEqual(focusBoxes.sticky!.bottom - 1)
    expect(focusBoxes.input!.bottom).toBeLessThanOrEqual(812)
    expect(focusBoxes.err!.top).toBeGreaterThanOrEqual(focusBoxes.sticky!.bottom - 1)
    expect(focusBoxes.err!.bottom).toBeLessThanOrEqual(812)
  })

  test("Item 6: 8 anonymous helpful requests without cookies count at most 1 vote per IP per 24h", async ({
    playwright,
  }) => {
    const reader = await playwright.request.newContext({ baseURL: BASE_URL })
    let reviewId = ""
    let initialCount = 0
    try {
      const revRes = await reader.get("/api/reviews?limit=1")
      expect(revRes.ok()).toBe(true)
      const revJson = (await revRes.json()) as {
        reviews?: Array<{ id: string; helpful_count?: number }>
      }
      expect(revJson.reviews?.length).toBeGreaterThan(0)
      reviewId = revJson.reviews![0].id
      initialCount = Number(revJson.reviews![0].helpful_count ?? 0)
    } finally {
      await reader.dispose()
    }

    const results: Array<{ status: number; added?: boolean; already_voted?: boolean; helpful_count?: number }> = []
    for (let i = 0; i < 8; i += 1) {
      // Fresh context every time => zero cookies carried between calls
      const anon = await playwright.request.newContext({
        baseURL: BASE_URL,
        extraHTTPHeaders: { Origin: BASE_URL },
      })
      try {
        const res = await anon.post(`/api/reviews/${encodeURIComponent(reviewId)}/helpful`, {
          data: {},
        })
        const json = (await res.json()) as {
          added?: boolean
          already_voted?: boolean
          helpful_count?: number
        }
        results.push({ status: res.status(), ...json })
      } finally {
        await anon.dispose()
      }
    }

    for (const r of results) {
      expect(r.status).toBe(200)
    }
    // Requests 2..8 MUST report already_voted: true and added: false
    for (let i = 1; i < results.length; i += 1) {
      expect(results[i].already_voted, `Request #${i + 1} must return already_voted: true`).toBe(true)
      expect(results[i].added, `Request #${i + 1} must return added: false`).toBe(false)
    }
    const finalCount = results[results.length - 1].helpful_count ?? initialCount
    expect(finalCount - initialCount).toBeLessThanOrEqual(1)
  })

  test("Item 7: one canonical /shop/<type> per product type; plural redirects permanently; sitemap, menu, and breadcrumbs use canonical handles", async ({
    playwright,
    page,
  }) => {
    const categories = loadCategories()
    const allTypes = categories.groups.flatMap((g) => g.types)
    const api = await playwright.request.newContext({ baseURL: BASE_URL })

    try {
      // 1. Check every product type canonical vs plural redirect
      for (const t of allTypes) {
        const canonRes = await api.get(`/shop/${t.type}`, { maxRedirects: 0 })
        expect(canonRes.status(), `/shop/${t.type} must return 200`).toBe(200)
        const html = await canonRes.text()
        const canonicalMatch = html.match(/<link[^>]+rel="canonical"[^>]+href="([^"]+)"/i)
        expect(canonicalMatch, `/shop/${t.type} missing canonical tag`).toBeTruthy()
        expect(canonicalMatch![1]).toMatch(new RegExp(`/shop/${t.type}$`))

        if (t.slug && t.slug !== t.type) {
          const pluralRes = await api.get(`/shop/${t.slug}?sort=price_asc`, { maxRedirects: 0 })
          expect(
            [301, 308].includes(pluralRes.status()),
            `/shop/${t.slug} must permanently redirect to /shop/${t.type}, got ${pluralRes.status()}`
          ).toBe(true)
          const loc = pluralRes.headers()["location"] || ""
          expect(loc).toContain(`/shop/${t.type}`)
          expect(loc).toContain("sort=price_asc")
        }
      }

      // 2. Check /api/menu links use canonical handles (never plural /shop/<slug>)
      const pluralSlugs = new Set(allTypes.filter((t) => t.slug !== t.type).map((t) => `/shop/${t.slug}`))
      const menuRes = await api.get("/api/menu")
      expect(menuRes.ok()).toBe(true)
      const menuText = await menuRes.text()
      for (const bad of pluralSlugs) {
        expect(menuText, `Menu must not link to non-canonical ${bad}`).not.toContain(`"${bad}"`)
      }

      // 3. Check sitemap URLs use canonical handles
      const smIndex = await (await api.get("/sitemap.xml")).text()
      const childUrls = Array.from(smIndex.matchAll(/<loc>([^<]+)<\/loc>/g)).map((m) => m[1])
      for (const u of childUrls) {
        const body = await (await api.get(u.replace(/^https?:\/\/[^/]+/, ""))).text()
        for (const bad of pluralSlugs) {
          expect(body, `Sitemap ${u} must not contain non-canonical ${bad}`).not.toContain(`${bad}</loc>`)
        }
      }
    } finally {
      await api.dispose()
    }

    // 4. Check product page breadcrumb links to canonical /shop/mug (never /shop/mugs)
    const mugHref = await firstProductHref(page, "/shop/mug")
    await page.goto(mugHref, { waitUntil: "networkidle" })
    const bcHrefs = await page
      .locator('nav[aria-label="Breadcrumb"] a')
      .evaluateAll((els) => els.map((e) => e.getAttribute("href") || ""))
    expect(bcHrefs).toContain("/shop/mug")
    expect(bcHrefs).not.toContain("/shop/mugs")
  })

  test("Item 9: no rendered storefront page contains 'placeholder' outside input placeholder attributes", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 844 })
    const mugHref = await firstProductHref(page, "/shop/mug")
    const routes = [
      "/",
      "/shop/mug",
      mugHref,
      "/cart",
      "/checkout",
      "/track-order",
      "/support",
      "/about",
      "/shipping",
      "/returns",
      "/privacy",
      "/terms",
      "/contact",
      "/reviews",
      "/guides",
    ]
    for (const route of routes) {
      const res = await page.goto(route, { waitUntil: "networkidle" })
      expect(res?.status(), `${route} should return 200`).toBe(200)
      const cleanedHtml = stripScriptsStylesAndInputPlaceholders(await page.content())
      const visibleText = await page.evaluate(() => document.body.innerText || "")
      expect(
        visibleText.toLowerCase(),
        `Visible text on ${route} must never contain "placeholder"`
      ).not.toContain("placeholder")
      expect(
        cleanedHtml.toLowerCase(),
        `Rendered HTML on ${route} must not contain "placeholder" outside input attributes`
      ).not.toContain("placeholder")
    }
  })

  test("Item 13: keyboard-only checkout completes entire order including State Listbox typeahead", async ({
    page,
  }) => {
    test.setTimeout(90_000)
    await page.setViewportSize({ width: 1280, height: 844 })
    await addApparelToCart(page, "/shop/hoodie", 1)
    await page.goto("/checkout", { waitUntil: "networkidle" })
    await expect(page.getByTestId("checkout-step-1")).toBeVisible()

    // Helper: tab from current focus until predicate on activeElement matches
    async function tabUntil(
      predicate: () => Promise<boolean>,
      label: string,
      maxTabs = 50
    ): Promise<void> {
      for (let i = 0; i < maxTabs; i += 1) {
        if (await predicate()) return
        await page.keyboard.press("Tab")
      }
      const activeDesc = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null
        return el ? `${el.tagName}#${el.id}[data-testid=${el.getAttribute("data-testid")}]` : "null"
      })
      throw new Error(`Could not reach ${label} via Tab within ${maxTabs} presses (ended on ${activeDesc})`)
    }

    const activeTestId = () =>
      page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null
        if (!el) return ""
        return (
          el.getAttribute("data-testid") ||
          el.closest("[data-testid]")?.getAttribute("data-testid") ||
          ""
        )
      })

    await tabUntil(async () => (await activeTestId()) === "checkout-email", "checkout-email")
    await page.keyboard.type(`kb-only-${Date.now()}@example.com`)

    await tabUntil(async () => (await activeTestId()) === "checkout-first-name", "checkout-first-name")
    await page.keyboard.type("Sam")

    await tabUntil(async () => (await activeTestId()) === "checkout-last-name", "checkout-last-name")
    await page.keyboard.type("Keyboard")

    await tabUntil(async () => (await activeTestId()) === "checkout-address1", "checkout-address1")
    await page.keyboard.type("500 Main St")

    await tabUntil(async () => (await activeTestId()) === "checkout-city", "checkout-city")
    await page.keyboard.type("Austin")

    // Reach State Listbox button via keyboard, open with Enter, type "Tex", press Enter -> Texas selected & focus returns to button
    await tabUntil(async () => (await activeTestId()) === "checkout-state", "checkout-state")
    const isComboboxButtonBefore = await page.evaluate(
      () => document.activeElement?.getAttribute("role") === "combobox"
    )
    expect(isComboboxButtonBefore).toBe(true)
    await page.keyboard.press("Enter")
    await expect(page.getByRole("listbox", { name: "State" })).toBeVisible()
    await page.keyboard.type("Tex")
    await page.keyboard.press("Enter")

    await expect(page.getByTestId("checkout-state")).toContainText("Texas")
    expect(await activeTestId(), "Focus must return to State trigger button after Enter selection").toBe(
      "checkout-state"
    )
    const isComboboxButtonAfter = await page.evaluate(
      () => document.activeElement?.getAttribute("role") === "combobox"
    )
    expect(isComboboxButtonAfter).toBe(true)

    await tabUntil(async () => (await activeTestId()) === "checkout-postal", "checkout-postal")
    await page.keyboard.type("78701")

    await tabUntil(async () => (await activeTestId()) === "step1-continue", "step1-continue")
    await page.keyboard.press("Enter")
    await expect(page.getByTestId("shipping-option-card").first()).toBeVisible()

    // Step 2 -> continue with keyboard
    await tabUntil(async () => (await activeTestId()) === "step2-continue", "step2-continue")
    await page.keyboard.press("Enter")
    await expect(page.getByTestId("payment-provider-manual-test")).toBeVisible()

    // Step 3 -> place order with keyboard
    await tabUntil(async () => (await activeTestId()) === "place-order-btn", "place-order-btn")
    await page.keyboard.press("Enter")

    await page.waitForURL("**/order/order_*", { timeout: 30_000 })
    await expect(page.getByTestId("order-confirmation-page")).toBeVisible()
  })
})
