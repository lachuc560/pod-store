import { mkdirSync } from "node:fs"
import { resolve } from "node:path"
import AxeBuilder from "@axe-core/playwright"
import { expect, type Page, test } from "@playwright/test"

const SCREENS_DIR = resolve(__dirname, "../../../docs/screens/T16")

async function scrollAndCaptureFull(page: Page, filename: string) {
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
  const href = await page.locator('[data-testid="product-card"] a').first().getAttribute("href")
  expect(href, `Expected product href on ${shopPath}`).toBeTruthy()
  return href!
}

test.describe("T16 storefront UI (N28 sticky desktop gallery, N29 compact phone themed rows, 375px payment step)", () => {
  test.beforeAll(() => {
    mkdirSync(SCREENS_DIR, { recursive: true })
  })

  test("N28: desktop 1280px product gallery and live preview stay sticky beside the buying column until its end", async ({
    browser,
  }) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 844 } })
    const page = await ctx.newPage()
    await page.addInitScript(() => {
      window.localStorage.setItem("pod_analytics_consent", "essential")
      document.cookie = "pod_consent=essential; Path=/; SameSite=Lax"
    })

    // 1. Personalised product (mug) at 1280px
    const mugHref = await firstProductHref(page, "/shop/mug")
    await page.goto(mugHref, { waitUntil: "networkidle" })
    await expect(page.locator("pod-personalizer input[data-input]:visible").first()).toBeVisible({
      timeout: 10000,
    })
    await assertNoSeriousAxe(page, "T16 N28 mug 1280px")

    await page.evaluate(() => window.scrollTo(0, 0))
    await page.waitForTimeout(100)
    await page.screenshot({ path: resolve(SCREENS_DIR, "product-personalised-1280-top.png") })

    // Scroll mid-way down the buying column (e.g. y = 900) and confirm BOTH stage and gallery strip stick without overlap
    await page.evaluate(() => window.scrollTo(0, 900))
    await page.waitForTimeout(150)

    const stickyMetrics = await page.evaluate(() => {
      const hero = document.querySelector<HTMLElement>('[data-testid="personaliser-section"]')
      const stage = document.querySelector<HTMLElement>(".pod-pz__stage-col")
      const bar = document.querySelector<HTMLElement>('[data-testid="personalised-gallery-controls"]')
      if (!hero || !stage) return null
      const hr = hero.getBoundingClientRect()
      const sr = stage.getBoundingClientRect()
      const br = bar ? bar.getBoundingClientRect() : null
      return {
        scrollY: window.scrollY,
        stagePosition: window.getComputedStyle(stage).position,
        stageTop: Math.round(sr.top),
        stageBottom: Math.round(sr.bottom),
        barPosition: bar ? window.getComputedStyle(bar).position : null,
        barTop: br ? Math.round(br.top) : null,
        barBottom: br ? Math.round(br.bottom) : null,
        heroBottom: Math.round(hr.bottom),
      }
    })
    console.log(`MEASURED_T16_N28_MUG_1280_SCROLLED=${JSON.stringify(stickyMetrics)}`)
    expect(stickyMetrics).toBeTruthy()
    expect(stickyMetrics!.stagePosition).toBe("sticky")
    expect(stickyMetrics!.stageTop).toBeGreaterThanOrEqual(8)
    expect(stickyMetrics!.stageTop).toBeLessThanOrEqual(40)
    expect(stickyMetrics!.stageBottom).toBeLessThanOrEqual(stickyMetrics!.heroBottom + 2)
    if (stickyMetrics!.barTop !== null) {
      expect(stickyMetrics!.barPosition).toBe("sticky")
      // Thumbnail bar sits cleanly below the stage with no overlap
      expect(stickyMetrics!.barTop).toBeGreaterThanOrEqual(stickyMetrics!.stageBottom - 2)
      expect(stickyMetrics!.barBottom!).toBeLessThanOrEqual(stickyMetrics!.heroBottom + 2)
    }

    await page.screenshot({ path: resolve(SCREENS_DIR, "product-personalised-1280-scrolled.png") })
    await scrollAndCaptureFull(page, "product-personalised-1280-full.png")

    // 2. Non-personalised apparel (hoodie) at 1280px
    const hoodieHref = await firstProductHref(page, "/shop/hoodie")
    await page.goto(hoodieHref, { waitUntil: "networkidle" })
    await page.evaluate(() => window.scrollTo(0, 750))
    await page.waitForTimeout(120)

    const apparelMetrics = await page.evaluate(() => {
      const media = document.querySelector<HTMLElement>('[class*="mediaCol"]')
      const buy = document.querySelector<HTMLElement>('[class*="buyCol"]')
      if (!media || !buy) return null
      const mr = media.getBoundingClientRect()
      const br = buy.getBoundingClientRect()
      return {
        mediaPosition: window.getComputedStyle(media).position,
        mediaTop: Math.round(mr.top),
        mediaBottom: Math.round(mr.bottom),
        buyBottom: Math.round(br.bottom),
      }
    })
    console.log(`MEASURED_T16_N28_HOODIE_1280_SCROLLED=${JSON.stringify(apparelMetrics)}`)
    expect(apparelMetrics).toBeTruthy()
    expect(apparelMetrics!.mediaPosition).toBe("sticky")
    expect(apparelMetrics!.mediaTop).toBeGreaterThanOrEqual(8)
    expect(apparelMetrics!.mediaTop).toBeLessThanOrEqual(40)
    expect(apparelMetrics!.mediaBottom).toBeLessThanOrEqual(apparelMetrics!.buyBottom + 2)

    await page.screenshot({ path: resolve(SCREENS_DIR, "product-apparel-1280-scrolled.png") })
    await ctx.close()
  })

  test("N29: 390px phone home page keeps compact 4-card horizontal rows for couples and pet people under 6600px", async ({
    browser,
  }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } })
    const page = await ctx.newPage()
    await page.addInitScript(() => {
      window.localStorage.setItem("pod_analytics_consent", "essential")
      document.cookie = "pod_consent=essential; Path=/; SameSite=Lax"
    })

    await page.goto("/", { waitUntil: "networkidle" })
    await assertNoSeriousAxe(page, "T16 N29 home 390px")

    const themedSection = page.getByTestId("home-themed-blocks")
    await expect(themedSection).toBeVisible()

    for (const block of [
      { id: "gifts-for-couples", heading: "Gifts for couples" },
      { id: "gifts-for-pet-people", heading: "Gifts for pet people" },
    ]) {
      const article = page.getByTestId(`themed-block-${block.id}`)
      await expect(article).toBeVisible()
      await expect(article.getByRole("heading", { name: block.heading })).toBeVisible()
      const shopAll = page.getByTestId(`themed-shop-all-${block.id}`)
      await expect(shopAll).toBeVisible()
      await expect(shopAll).toContainText("Shop all")

      const rowMetrics = await page.evaluate((bid) => {
        const row = document.querySelector<HTMLElement>(`[data-testid="themed-products-${bid}"]`)
        if (!row) return null
        const cards = [...row.querySelectorAll<HTMLElement>('[data-testid="product-card"]')]
        const tops = cards.map((c) => Math.round(c.getBoundingClientRect().top))
        return {
          cardCount: cards.length,
          distinctTops: new Set(tops).size,
          scrollWidth: Math.round(row.scrollWidth),
          clientWidth: Math.round(row.clientWidth),
        }
      }, block.id)
      console.log(`MEASURED_T16_N29_${block.id}_390=${JSON.stringify(rowMetrics)}`)
      expect(rowMetrics).toBeTruthy()
      expect(rowMetrics!.cardCount).toBe(4)
      // All 4 cards sit on ONE horizontal row
      expect(rowMetrics!.distinctTops).toBe(1)
      expect(rowMetrics!.scrollWidth).toBeGreaterThan(rowMetrics!.clientWidth)
    }

    await scrollAndCaptureFull(page, "home-390.png")

    const pageHeight = await page.evaluate(() => document.documentElement.scrollHeight)
    const headerHeight = await page.evaluate(() =>
      Math.round(document.querySelector("header")?.getBoundingClientRect().height || 0)
    )
    console.log(`MEASURED_T16_HOME_390_HEIGHT=${pageHeight} HEADER_390=${headerHeight}`)
    expect(pageHeight).toBeLessThan(6600)

    // No horizontal page overflow at 390px
    const pageOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    )
    expect(pageOverflow).toBeLessThanOrEqual(1)

    await ctx.close()

    // Desktop 1280px home screenshot for visual parity check
    const ctxD = await browser.newContext({ viewport: { width: 1280, height: 844 } })
    const pageD = await ctxD.newPage()
    await pageD.addInitScript(() => {
      window.localStorage.setItem("pod_analytics_consent", "essential")
      document.cookie = "pod_consent=essential; Path=/; SameSite=Lax"
    })
    await pageD.goto("/", { waitUntil: "networkidle" })
    await scrollAndCaptureFull(pageD, "home-1280.png")
    await ctxD.close()
  })

  test("Checkout Step 3 at 375px phone: no element inside payment step is wider than its card", async ({
    browser,
  }) => {
    const ctx = await browser.newContext({ viewport: { width: 375, height: 812 } })
    const page = await ctx.newPage()
    await page.addInitScript(() => {
      window.localStorage.setItem("pod_analytics_consent", "essential")
      document.cookie = "pod_consent=essential; Path=/; SameSite=Lax"
    })

    const hoodieHref = await firstProductHref(page, "/shop/hoodie")
    await page.goto(hoodieHref, { waitUntil: "networkidle" })
    await page.getByTestId("add-to-cart").click()
    await expect(page.getByTestId("cart-drawer")).toBeVisible({ timeout: 30_000 })
    await page.goto("/checkout", { waitUntil: "networkidle" })

    await page.getByTestId("checkout-email").fill("phone375-pay@example.com")
    await page.getByTestId("checkout-first-name").fill("Sam")
    await page.getByTestId("checkout-last-name").fill("Taylor")
    await page.getByTestId("checkout-address1").fill("200 Main St")
    await page.getByTestId("checkout-city").fill("Austin")
    await page.getByTestId("checkout-state").locator("button").click()
    await page.getByRole("option", { name: /Texas/i }).click()
    await page.getByTestId("checkout-postal").fill("78701")
    await page.getByTestId("step1-continue").click()
    await expect(page.getByTestId("shipping-option-card").first()).toBeVisible({ timeout: 10000 })
    await page.getByTestId("step2-continue").click()
    await expect(page.getByTestId("payment-provider-manual-test")).toBeVisible()

    const overflow = await page.evaluate(() => {
      const stepCard = document.querySelector<HTMLElement>('[data-testid="checkout-step-3"]')
      if (!stepCard) return [{ reason: "missing checkout-step-3" }]
      const stepRect = stepCard.getBoundingClientRect()
      const issues: Array<Record<string, unknown>> = []
      for (const el of stepCard.querySelectorAll<HTMLElement>("*")) {
        const style = window.getComputedStyle(el)
        if (style.display === "none" || style.visibility === "hidden") continue
        const rect = el.getBoundingClientRect()
        if (rect.width === 0 && rect.height === 0) continue
        if (rect.width > stepRect.width + 1 || rect.right > stepRect.right + 1) {
          issues.push({
            tag: el.tagName,
            text: (el.textContent || "").trim().slice(0, 60),
            elWidth: Math.round(rect.width),
            cardWidth: Math.round(stepRect.width),
          })
        }
      }
      return issues
    })
    expect(overflow).toEqual([])
    await ctx.close()
  })
})
