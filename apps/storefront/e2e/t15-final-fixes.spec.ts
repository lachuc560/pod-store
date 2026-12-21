import { mkdirSync } from "node:fs"
import { resolve } from "node:path"
import AxeBuilder from "@axe-core/playwright"
import { expect, type Page, test } from "@playwright/test"

const SCREENS_DIR = resolve(__dirname, "../../../docs/screens/T15")
const BASELINE_HOME_390_HEIGHT = 8519

async function scrollAndCapture(page: Page, filename: string) {
  await page.evaluate(async () => {
    const step = 480
    for (let y = 0; y < document.body.scrollHeight; y += step) {
      window.scrollTo(0, y)
      await new Promise((r) => setTimeout(r, 40))
    }
    window.scrollTo(0, document.body.scrollHeight)
    await new Promise((r) => setTimeout(r, 120))
    window.scrollTo(0, 0)
    await new Promise((r) => setTimeout(r, 100))
  })
  await page.waitForLoadState("networkidle").catch(() => {})
  await page.screenshot({ path: resolve(SCREENS_DIR, filename), fullPage: true })
}

async function assertNoSeriousAxe(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).analyze()
  const serious = results.violations.filter(
    (v) => v.impact === "critical" || v.impact === "serious"
  )
  expect(
    serious,
    `${label}: axe serious/critical violations: ${serious.map((v) => v.id).join(", ")}`
  ).toEqual([])
}

async function firstProductHref(page: Page, shopPath: string): Promise<string> {
  await page.goto(shopPath, { waitUntil: "networkidle" })
  const href = await page
    .locator('[data-testid="product-card"] a')
    .first()
    .getAttribute("href")
  expect(href, `Expected product href on ${shopPath}`).toBeTruthy()
  return href!
}

test.describe("T15 experience fixes (N20, N21, N22, section 5 items 2-4)", () => {
  test.beforeAll(() => {
    mkdirSync(SCREENS_DIR, { recursive: true })
  })

  // Fresh session screenshots + N20 cookie notice height, placement & persistence for BOTH choices
  for (const width of [390, 1280]) {
    test(`N20 cookie notice fresh session, placement, and persistence (${width}px)`, async ({
      browser,
    }) => {
      // 1. Fresh session: test "essential" choice persists across routes & reload
      const ctx1 = await browser.newContext({ viewport: { width, height: 844 } })
      const page1 = await ctx1.newPage()
      await page1.goto("/", { waitUntil: "networkidle" })
      const banner = page1.getByTestId("consent-banner")
      await expect(banner).toBeVisible()

      if (width === 390) {
        const box = await banner.boundingBox()
        expect(box).toBeTruthy()
        console.log(`MEASURED_T15_CONSENT_390_HEIGHT=${Math.round(box!.height)}`)
        expect(box!.height).toBeLessThanOrEqual(72)
      }

      await scrollAndCapture(page1, `fresh-notice-home-${width}.png`)

      // Check below-content-flow placement on tracking page before choosing
      await page1.goto("/track-order", { waitUntil: "networkidle" })
      const trackWrap = page1.locator('[data-placement="below-flow"]')
      await expect(trackWrap).toBeVisible()
      await expect(page1.getByTestId("consent-banner")).toBeVisible()

      // Choose "Essential only" -> disappears and persists across routes & reload
      await page1.getByTestId("consent-essential").click()
      await expect(page1.getByTestId("consent-banner")).toHaveCount(0)
      await page1.goto("/shop/mug", { waitUntil: "networkidle" })
      await expect(page1.getByTestId("consent-banner")).toHaveCount(0)
      await page1.reload({ waitUntil: "networkidle" })
      await expect(page1.getByTestId("consent-banner")).toHaveCount(0)
      await ctx1.close()

      // 2. Fresh session: test "all" ("Accept analytics") choice persists across routes & reload
      const ctx2 = await browser.newContext({ viewport: { width, height: 844 } })
      const page2 = await ctx2.newPage()
      await page2.goto("/", { waitUntil: "networkidle" })
      await expect(page2.getByTestId("consent-banner")).toBeVisible()
      await page2.getByTestId("consent-accept").click()
      await expect(page2.getByTestId("consent-banner")).toHaveCount(0)
      await page2.goto("/track-order", { waitUntil: "networkidle" })
      await expect(page2.getByTestId("consent-banner")).toHaveCount(0)
      await page2.reload({ waitUntil: "networkidle" })
      await expect(page2.getByTestId("consent-banner")).toHaveCount(0)
      await ctx2.close()
    })
  }

  for (const width of [390, 1280]) {
    test(`Home, Personalized Mug, Apparel, Checkout Step 2, Confirmation, Tracking (${width}px, consent stored)`, async ({
      browser,
    }) => {
      const ctx = await browser.newContext({ viewport: { width, height: 844 } })
      const page = await ctx.newPage()

      // Pre-store cookie choice so the notice never renders during main shopping screenshots
      await page.addInitScript(() => {
        window.localStorage.setItem("pod_analytics_consent", "essential")
        document.cookie = "pod_consent=essential; Path=/; SameSite=Lax"
      })

      // 1. HOME PAGE (Item 11: >= 30% shorter on 390px phone)
      await page.goto("/", { waitUntil: "networkidle" })
      await expect(page.getByTestId("consent-banner")).toHaveCount(0)
      await assertNoSeriousAxe(page, `T15 home ${width}px`)

      await expect(page.getByTestId("home-seasonal-block")).toBeVisible()
      await expect(page.getByTestId("home-topic-tiles")).toBeVisible()
      await expect(page.getByTestId("home-product-row")).toBeVisible()
      await expect(page.getByTestId("home-recipient-occasion")).toBeVisible()
      await expect(page.getByTestId("home-gift-guides")).toBeVisible()
      await expect(page.getByTestId("browse-all-types-link")).toBeVisible()
      await expect(page.getByTestId("browse-all-interests-link")).toBeVisible()

      await scrollAndCapture(page, `home-${width}.png`)

      if (width === 390) {
        const afterHeight = await page.evaluate(() => document.documentElement.scrollHeight)
        const headerHeight = await page.evaluate(
          () => Math.round(document.querySelector("header")?.getBoundingClientRect().height || 0)
        )
        const reductionPct = ((BASELINE_HOME_390_HEIGHT - afterHeight) / BASELINE_HOME_390_HEIGHT) * 100
        console.log(
          `MEASURED_T15_HOME_390_AFTER=${afterHeight} BASELINE=${BASELINE_HOME_390_HEIGHT} REDUCTION_PCT=${reductionPct.toFixed(1)} HEADER_390=${headerHeight}`
        )
        expect(afterHeight).toBeLessThanOrEqual(Math.floor(BASELINE_HOME_390_HEIGHT * 0.7))
      }

      // 2. PERSONALISED PRODUCT (Item 8 / N21 + Item 9 / Section 5 item 2 + Item 10 / Section 5 item 4)
      const mugHref = await firstProductHref(page, "/shop/mug")
      await page.goto(mugHref, { waitUntil: "networkidle" })
      await expect(page.getByTestId("consent-banner")).toHaveCount(0)
      await assertNoSeriousAxe(page, `T15 mug ${width}px`)

      // Wait for <pod-personalizer> to mount and render fields
      const inputs = page.locator("pod-personalizer input[data-input]:visible")
      await expect(inputs.first()).toBeVisible({ timeout: 10000 })
      const inputCount = await inputs.count()
      expect(inputCount).toBeGreaterThanOrEqual(1)

      // N21: Example text is placeholder only, never value; preview starts with "Example" tag
      for (let i = 0; i < inputCount; i += 1) {
        await expect(inputs.nth(i)).toHaveValue("")
      }
      const modeTag = page.getByTestId("preview-mode-tag")
      await expect(modeTag).toHaveText("Example")

      // Focus first input: on phones, sticky preview stays visible and <= 34% viewport height
      await inputs.first().focus()
      if (width === 390) {
        const stageMetrics = await page.evaluate(() => {
          const host = document.querySelector("pod-personalizer")
          const stageCol = document.querySelector<HTMLElement>(".pod-pz__stage-col")
          if (!host || !stageCol) return null
          const rect = stageCol.getBoundingClientRect()
          const style = window.getComputedStyle(stageCol)
          return {
            focusedAttr: host.getAttribute("data-field-focused"),
            position: style.position,
            height: Math.round(rect.height),
            viewportHeight: window.innerHeight,
            ratio: rect.height / window.innerHeight,
          }
        })
        expect(stageMetrics).toBeTruthy()
        console.log(`MEASURED_T15_STICKY_PREVIEW_390=${JSON.stringify(stageMetrics)}`)
        expect(stageMetrics!.focusedAttr).toBe("true")
        expect(stageMetrics!.position).toBe("sticky")
        expect(stageMetrics!.ratio).toBeLessThanOrEqual(0.345)
      }

      // Type into first 2 inputs (or all if fewer) -> tag becomes "Your design", check mark appears, progress updates
      const toFill = Math.min(2, inputCount)
      for (let i = 0; i < toFill; i += 1) {
        await inputs.nth(i).fill(i === 0 ? "Grandma Rose" : "Lily")
      }
      await expect(modeTag).toHaveText("Your design")
      if (inputCount >= 2) {
        const progressText = await page.locator("pod-personalizer [data-progress]").innerText()
        expect(progressText).toMatch(/\d+ of \d+ details added|All details added/)
      }
      // First field shows visible check mark
      const firstCheck = page.locator("pod-personalizer .pod-pz-field.is-done [data-field-check]").first()
      await expect(firstCheck).toBeVisible()

      // Capture screenshot with shopper input entered
      await inputs.first().blur()
      await scrollAndCapture(page, `product-personalised-${width}.png`)

      // Section 5 item 4: verify vertical order below buy button on every width
      const orderCheck = await page.evaluate(() => {
        const topOf = (tid: string) => {
          const el = document.querySelector(`[data-testid="${tid}"]`)
          return el ? el.getBoundingClientRect().top + window.scrollY : -1
        }
        return {
          buyTop: topOf("add-to-cart"),
          deliveryTop: topOf("delivery-one-line"),
          breaksTop: topOf("quantity-breaks"),
          guaranteeTop: topOf("guarantee-section"),
          descTop: topOf("product-description"),
          detailsTop: topOf("product-details-accordion"),
        }
      })
      expect(orderCheck.buyTop).toBeLessThan(orderCheck.deliveryTop)
      expect(orderCheck.deliveryTop).toBeLessThan(orderCheck.breaksTop)
      expect(orderCheck.breaksTop).toBeLessThan(orderCheck.guaranteeTop)
      expect(orderCheck.guaranteeTop).toBeLessThan(orderCheck.descTop)
      expect(orderCheck.descTop).toBeLessThan(orderCheck.detailsTop)

      // Product details starts closed on phones and open on desktop; it reveals SKU/features when open
      const detailsAcc = page.getByTestId("product-details-accordion")
      await expect(detailsAcc).toHaveJSProperty("open", width >= 990)
      if (width < 990) await page.getByTestId("product-details-summary").click()
      await expect(detailsAcc).toHaveJSProperty("open", true)
      await expect(page.getByTestId("product-features")).toBeVisible()
      await expect(page.getByTestId("feature-sku")).not.toBeEmpty()

      // 3. NON-PERSONALISED APPAREL + CHECKOUT STEP 2 (Item 12 / N22)
      const hoodieHref = await firstProductHref(page, "/shop/hoodie")
      await page.goto(hoodieHref, { waitUntil: "networkidle" })
      await scrollAndCapture(page, `product-apparel-${width}.png`)

      await page.getByTestId("add-to-cart").click()
      await expect(page.getByTestId("cart-drawer")).toBeVisible({ timeout: 30_000 })
      await page.goto("/checkout", { waitUntil: "networkidle" })
      await expect(page.getByTestId("consent-banner")).toHaveCount(0)

      await page.getByTestId("checkout-email").fill("t15-delivery@example.com")
      await page.getByTestId("checkout-first-name").fill("Alex")
      await page.getByTestId("checkout-last-name").fill("Morgan")
      await page.getByTestId("checkout-address1").fill("410 Oak Ave")
      await page.getByTestId("checkout-city").fill("Austin")
      await page.getByTestId("checkout-state").locator("button").click()
      await page.getByRole("option", { name: /Texas/i }).click()
      await page.getByTestId("checkout-postal").fill("78701")
      await page.getByTestId("step1-continue").click()

      const cards = page.getByTestId("shipping-option-card")
      await expect(cards.first()).toBeVisible({ timeout: 10000 })

      // N22: Verify two-row shipping option on phones (row 1 = method + price, row 2 = full arrival on one line)
      // and premium shipping benefit line from data/site.json
      const shippingMetrics = await page.evaluate(() => {
        const optionCards = [...document.querySelectorAll<HTMLElement>('[data-testid="shipping-option-card"]')]
        return optionCards.map((card) => {
          const row1 = card.querySelector<HTMLElement>('[data-testid="shipping-option-row-1"]')
          const est = card.querySelector<HTMLElement>('[data-testid="shipping-estimate"]')
          const benefit = card.querySelector<HTMLElement>('[data-testid="shipping-premium-benefit"]')
          return {
            code: card.dataset.shippingCode,
            row1Top: row1 ? Math.round(row1.getBoundingClientRect().top) : -1,
            estTop: est ? Math.round(est.getBoundingClientRect().top) : -1,
            estHeight: est ? Math.round(est.getBoundingClientRect().height) : -1,
            estText: est?.innerText.trim() || "",
            benefitText: benefit?.innerText.trim() || null,
          }
        })
      })
      console.log(`MEASURED_T15_SHIPPING_${width}=${JSON.stringify(shippingMetrics)}`)
      expect(shippingMetrics.length).toBeGreaterThanOrEqual(2)
      for (const m of shippingMetrics) {
        expect(m.row1Top).toBeLessThan(m.estTop)
        // Single-line arrival range (never wrapped onto two lines)
        expect(m.estHeight).toBeLessThanOrEqual(26)
      }
      const premiumCard = shippingMetrics.find((m) => m.code === "premium")
      expect(premiumCard?.benefitText).toBeTruthy()

      await scrollAndCapture(page, `checkout-step2-${width}.png`)

      // 4. TRACKING PAGE screenshot (consent stored -> absent)
      await page.goto("/track-order", { waitUntil: "networkidle" })
      await expect(page.getByTestId("consent-banner")).toHaveCount(0)
      await scrollAndCapture(page, `track-order-${width}.png`)

      await ctx.close()
    })
  }
})
