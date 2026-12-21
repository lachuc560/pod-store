import { mkdirSync } from "node:fs"
import { resolve } from "node:path"
import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Page } from "@playwright/test"

const REPO_ROOT = resolve(process.cwd(), "../..")
const SCREENS_DIR = resolve(REPO_ROOT, "docs/screens/T12-fixes")

async function assertNoSeriousAxe(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).analyze()
  const severe = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical"
  )
  expect(severe, `Axe serious/critical violations on ${label}`).toEqual([])
}

async function scrollAndCapture(page: Page, filename: string) {
  mkdirSync(SCREENS_DIR, { recursive: true })
  await page.evaluate(async () => {
    const step = Math.max(300, Math.floor(window.innerHeight * 0.65))
    const waitVisibleImgs = async () => {
      const vw = window.innerWidth
      const vh = window.innerHeight
      const pending = [...document.querySelectorAll("img")].filter((img) => {
        const r = img.getBoundingClientRect()
        if (r.width === 0 || r.height === 0) return false
        return r.bottom > -200 && r.top < vh + 200 && r.right > 0 && r.left < vw && !img.complete
      })
      if (pending.length === 0) return
      await Promise.race([
        Promise.all(
          pending.map(
            (img) =>
              new Promise<void>((res) => {
                img.addEventListener("load", () => res(), { once: true })
                img.addEventListener("error", () => res(), { once: true })
              })
          )
        ),
        new Promise((r) => setTimeout(r, 1500)),
      ])
    }
    for (let y = 0; y <= document.body.scrollHeight; y += step) {
      window.scrollTo(0, y)
      await new Promise((r) => setTimeout(r, 120))
      await waitVisibleImgs()
    }
    window.scrollTo(0, document.body.scrollHeight)
    await new Promise((r) => setTimeout(r, 180))
    await waitVisibleImgs()
    window.scrollTo(0, 0)
    await new Promise((r) => setTimeout(r, 200))
  })
  const broken = await page.evaluate(() =>
    [...document.querySelectorAll("img")]
      .filter((img) => img.complete && img.naturalWidth === 0)
      .map((img) => img.getAttribute("src") || "")
  )
  expect(broken, `Broken images on ${filename}`).toEqual([])
  await page.screenshot({ path: resolve(SCREENS_DIR, filename), fullPage: true })
}

async function firstProductHref(page: Page, listingPath: string): Promise<string> {
  await page.goto(listingPath, { waitUntil: "networkidle" })
  const href = await page.locator('[data-testid="product-card"] a').first().getAttribute("href")
  expect(href).toBeTruthy()
  return href!
}

test.describe.configure({ mode: "serial" })

for (const width of [390, 1280]) {
  test.describe(`T12-fixes-ux phone & desktop verification (${width}px)`, () => {
    test.use({ viewport: { width, height: 844 } })

    test("home hierarchy, header <= 132px, cookie <= 96px, deduped designs, listings, reviews, support", async ({
      page,
    }) => {
      test.setTimeout(90000)

      // 1. Home page
      await page.goto("/", { waitUntil: "networkidle" })
      await assertNoSeriousAxe(page, `home ${width}px`)

      // Item 11: Header height <= 132px on phone & non-sticky
      const headerMetrics = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="site-header"]') as HTMLElement | null
        if (!el) return null
        const style = getComputedStyle(el)
        return {
          height: Math.round(el.getBoundingClientRect().height),
          position: style.position,
        }
      })
      expect(headerMetrics).toBeTruthy()
      expect(headerMetrics!.position).not.toBe("sticky")
      if (width === 390) {
        console.log(`MEASURED_390_HEADER_PX=${headerMetrics!.height}`)
        expect(headerMetrics!.height).toBeLessThanOrEqual(132)
        await expect(page.getByTestId("trending-chips")).toBeHidden()
      }

      // Item 1: Hero order & above the fold at 390x844
      const homeOrder = await page.evaluate(() => {
        const topOf = (tid: string) => {
          const el = document.querySelector(`[data-testid="${tid}"]`)
          return el ? el.getBoundingClientRect().top : -1
        }
        const h1 = document.querySelector("h1")
        const heroBtn = document.querySelector('[data-testid="home-seasonal-block"] a')
        return {
          heroTop: topOf("home-seasonal-block"),
          topicsTop: topOf("home-topic-tiles"),
          newRowTop: topOf("home-product-row"),
          recipientsTop: topOf("home-recipient-occasion"),
          typesTop: topOf("home-product-type-tiles"),
          h1Bottom: h1 ? Math.round(h1.getBoundingClientRect().bottom) : 9999,
          ctaBottom: heroBtn ? Math.round(heroBtn.getBoundingClientRect().bottom) : 9999,
        }
      })
      expect(homeOrder.heroTop).toBeLessThan(homeOrder.topicsTop)
      expect(homeOrder.topicsTop).toBeLessThan(homeOrder.newRowTop)
      expect(homeOrder.newRowTop).toBeLessThan(homeOrder.recipientsTop)
      expect(homeOrder.recipientsTop).toBeLessThan(homeOrder.typesTop)
      if (width === 390) {
        expect(homeOrder.h1Bottom).toBeLessThanOrEqual(844)
        expect(homeOrder.ctaBottom).toBeLessThanOrEqual(844)
      }

      // Item 2: No duplicate design titles in New this week row
      const rowTitles = await page
        .getByTestId("home-product-row")
        .locator('[data-testid="product-card"] h3')
        .allInnerTexts()
      const normTitles = rowTitles.map((t) => t.trim().toLowerCase())
      expect(new Set(normTitles).size).toBe(normTitles.length)

      // Item 6: Cookie notice <= 96px on phone
      const consent = page.getByTestId("consent-banner")
      await expect(consent).toBeVisible()
      if (width === 390) {
        const consentHeight = await consent.evaluate((el) =>
          Math.round(el.getBoundingClientRect().height)
        )
        console.log(`MEASURED_390_CONSENT_PX=${consentHeight}`)
        expect(consentHeight).toBeLessThanOrEqual(96)
      }

      // Item 7: Footer accordions closed by default on phone
      if (width === 390) {
        const details0 = page.getByTestId("footer-details-0")
        const acc0 = page.getByTestId("footer-accordion-0")
        await expect(acc0).toBeVisible()
        await expect(details0).toHaveJSProperty("open", false)
        await acc0.click()
        await expect(details0).toHaveJSProperty("open", true)
        await acc0.click()
        await expect(details0).toHaveJSProperty("open", false)
      }

      await scrollAndCapture(page, `home-${width}.png`)

      // 2. Listing page (/shop/mug): Item 10
      await page.goto("/shop/mug", { waitUntil: "networkidle" })
      await assertNoSeriousAxe(page, `/shop/mug ${width}px`)
      // Only 6 mugs -> 1 page -> pagination hidden
      await expect(page.locator('nav[aria-label="Pagination"]')).toHaveCount(0)
      await expect(page.getByTestId("listing-intro-toggle")).toBeVisible()
      if (width === 390) {
        const chipOverflow = await page.evaluate(() => {
          const de = document.documentElement
          return de.scrollWidth - de.clientWidth
        })
        expect(chipOverflow).toBeLessThanOrEqual(1)
      }
      await scrollAndCapture(page, `shop-mug-${width}.png`)

      // 3. Reviews hub (/reviews): Item 5
      await page.goto("/reviews", { waitUntil: "networkidle" })
      await assertNoSeriousAxe(page, `/reviews ${width}px`)
      await expect(page.getByTestId("reviews-sort-trigger")).toBeVisible()
      await expect(page.getByTestId("reviews-with-photos-toggle")).toContainText("Photos only")
      if (width === 390) {
        const filterBtn = page.getByTestId("reviews-filter-open")
        await expect(filterBtn).toBeVisible()
        await expect(page.getByTestId("reviews-by-product-type")).toBeHidden()
        await expect(page.getByTestId("reviews-search-input")).toBeHidden()
        await filterBtn.click()
        const sheet = page.getByTestId("reviews-filter-sheet")
        await expect(sheet).toBeVisible()
        await page.keyboard.press("Escape")
        await expect(sheet).toHaveCount(0)
      }
      await scrollAndCapture(page, `reviews-${width}.png`)

      // 4. Support page (/support?order=%231042): Item 8 & Item 7 (newsletter hidden)
      await page.goto("/support?order=%231042", { waitUntil: "networkidle" })
      await assertNoSeriousAxe(page, `/support ${width}px`)
      await expect(page.getByTestId("support-order-number")).toHaveValue("#1042")
      await expect(page.getByTestId("support-reply-time")).toBeVisible()
      await expect(page.getByTestId("footer-newsletter")).toHaveCount(0)
      if (width === 390) {
        const shortcuts = page.getByTestId("support-shortcuts")
        await expect(shortcuts).toBeVisible()
        const shortcutTop = await shortcuts.evaluate((el) => el.getBoundingClientRect().top)
        const formTop = await page
          .locator("main form")
          .first()
          .evaluate((el) => el.getBoundingClientRect().top)
        expect(shortcutTop).toBeLessThan(formTop)
        await page.getByTestId("shortcut-damaged-item").click()
        await expect(page.getByTestId("support-topic-trigger")).toContainText("Damaged")

        // Verify upload failure + retry + "Photo attached" + remove flow
        const tinyPng = Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
          "base64"
        )
        let failOnce = true
        await page.route("**/api/uploads", async (route) => {
          if (failOnce) {
            failOnce = false
            await route.fulfill({
              status: 500,
              contentType: "application/json",
              body: JSON.stringify({ error: "Upload interrupted. Please retry." }),
            })
            return
          }
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              id: "podupl_test_retry_ok",
              url: "/img/ornament-wreath.jpg?w=96",
              width: 100,
              height: 100,
              mime_type: "image/png",
            }),
          })
        })
        await page.locator("#support-photo").setInputFiles({
          name: "damage.png",
          mimeType: "image/png",
          buffer: tinyPng,
        })
        await expect(page.getByTestId("support-upload-error")).toBeVisible()
        await expect(page.getByTestId("support-upload-retry")).toBeVisible()
        await page.getByTestId("support-upload-retry").click()
        await expect(page.getByTestId("support-photo-attached")).toContainText("Photo attached")
        await page.getByTestId("support-photo-remove").click()
        await expect(page.getByTestId("support-photo-attached")).toHaveCount(0)
        await page.unroute("**/api/uploads")
      }
      await scrollAndCapture(page, `support-${width}.png`)
    })

    test("product pages: live preview Updated announcement, sticky bar thumbnail & total reconciliation, zero cookie overlap, phone accordions", async ({
      page,
    }) => {
      test.setTimeout(90000)

      // A. Apparel product (hoodie with quantity breaks)
      const hoodieHref = await firstProductHref(page, "/shop/hoodie")
      await page.goto(hoodieHref, { waitUntil: "networkidle" })
      await assertNoSeriousAxe(page, `product apparel ${width}px`)
      await expect(page.getByTestId("delivery-one-line")).toContainText("Arrives")

      if (width === 390) {
        // T15 item 10: Quantity breaks and guarantee are directly visible below delivery line;
        // delivery calculator and payment options accordions stay collapsed by default on phone
        await expect(page.getByTestId("quantity-breaks")).toBeVisible()
        await expect(page.getByTestId("guarantee-section")).toBeVisible()
        await expect(page.getByTestId("accordion-trigger-delivery")).toHaveAttribute(
          "aria-expanded",
          "false"
        )
        await expect(page.getByTestId("accordion-trigger-payments")).toHaveAttribute(
          "aria-expanded",
          "false"
        )

        // Increase quantity to 2 (5% break: $44.95 -> $42.70 * 2 = $85.40) and verify sticky bar total
        await page.getByRole("button", { name: "Increase quantity" }).click()
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
        const sticky = page.getByTestId("sticky-buy-bar")
        await expect(sticky).toBeVisible()
        await expect(page.getByTestId("sticky-total-price")).toHaveText("$85.40")

        // Verify zero overlap between sticky buy bar and cookie notice at bottom of page
        const overlap = await page.evaluate(() => {
          const stickyEl = document.querySelector('[data-testid="sticky-buy-bar"]')
          const consentEl = document.querySelector('[data-testid="consent-banner"]')
          if (!stickyEl || !consentEl) return false
          const sr = stickyEl.getBoundingClientRect()
          const cr = consentEl.getBoundingClientRect()
          return cr.bottom > sr.top + 1 && cr.top < sr.bottom - 1
        })
        expect(overlap).toBe(false)
        await page.evaluate(() => window.scrollTo(0, 0))
      }

      await scrollAndCapture(page, `product-apparel-${width}.png`)

      // B. Personalised product (ornament)
      const ornamentHref = await firstProductHref(page, "/shop/ornament")
      await page.goto(ornamentHref, { waitUntil: "networkidle" })
      await assertNoSeriousAxe(page, `product personalized ${width}px`)

      await expect(page.getByTestId("live-preview-label")).toHaveText("Live preview")
      const firstInput = page.locator("pod-personalizer input[data-input]:visible").first()
      await firstInput.fill("The Miller Family")
      await expect(page.getByTestId("live-preview-status")).toHaveText("Updated")

      if (width === 390) {
        await firstInput.blur()
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
        await expect(page.getByTestId("sticky-buy-bar")).toBeVisible()
        await expect(page.getByTestId("sticky-preview-thumb")).toBeVisible()
        await page.evaluate(() => window.scrollTo(0, 0))
      }

      await scrollAndCapture(page, `product-personalised-${width}.png`)
    })
  })
}

test.describe("T12-fixes-ux account & personalized reorder (390px + 1280px)", () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test("account page: smaller heading, truncated email with title, View order beside Track order, personalized reorder opens product page", async ({
    page,
  }) => {
    test.setTimeout(90000)
    const email = `t12ux-${Date.now()}@example.com`
    const password = "TestPassword123!"

    // Register via /account/register
    await page.goto("/account/register", { waitUntil: "networkidle" })
    await page.locator("#register-first-name").fill("Jordan")
    await page.locator("#register-last-name").fill("Lee")
    await page.locator("#register-email").fill(email)
    await page.locator("#register-password").fill(password)
    await page.getByTestId("register-form").getByRole("button", { name: "Create account" }).click()
    await page.waitForURL("**/account", { timeout: 20000 })

    // Verify Support prefills signed-in email
    await page.goto("/support", { waitUntil: "networkidle" })
    await expect(page.getByTestId("support-email")).toHaveValue(email)

    // Place a signed-in order for a personalised ornament
    const ornamentHref = await firstProductHref(page, "/shop/ornament")
    await page.goto(ornamentHref, { waitUntil: "networkidle" })
    const inputs = page.locator("pod-personalizer input[data-input]:visible")
    const inputCount = await inputs.count()
    for (let i = 0; i < inputCount; i++) {
      await inputs.nth(i).fill(i === 0 ? "Jordan Family" : "2026")
    }
    await page.getByTestId("add-to-cart").click()
    await expect(page.getByTestId("cart-drawer")).toBeVisible({ timeout: 15000 })
    await page.getByTestId("drawer-checkout").click()
    await page.waitForURL("**/checkout")

    await page.getByTestId("checkout-email").fill(email)
    await page.getByTestId("checkout-first-name").fill("Jordan")
    await page.getByTestId("checkout-last-name").fill("Lee")
    await page.getByTestId("checkout-address1").fill("202 Oak Ave")
    await page.getByTestId("checkout-city").fill("Austin")
    await page.getByTestId("checkout-state").click()
    await page.getByRole("option", { name: "Texas" }).click()
    await page.getByTestId("checkout-postal").fill("78701")
    await page.getByTestId("step1-continue").click()
    await page.getByTestId("step2-continue").click()
    await page.getByTestId("place-order-btn").click()
    await page.waitForURL("**/order/order_*", { timeout: 30000 })

    // Visit /account at 390px
    await page.goto("/account", { waitUntil: "networkidle" })
    await assertNoSeriousAxe(page, "/account 390px")
    await expect(page.locator("h1")).toHaveText("Your account")
    await expect(page.getByTestId("footer-newsletter")).toHaveCount(0)

    // Email truncated in middle with full value in title
    const emailEl = page.getByTestId("account-email")
    await expect(emailEl).toHaveAttribute("title", email)
    const shownEmailText = await emailEl.innerText()
    expect(shownEmailText).toContain("...")
    expect(shownEmailText).not.toContain(email)

    // View order beside Track order
    await expect(page.getByTestId("account-view-order").first()).toBeVisible()
    await expect(page.getByTestId("account-track-order").first()).toBeVisible()
    await scrollAndCapture(page, "account-390.png")

    // Verify /account at 1280px as well
    await page.setViewportSize({ width: 1280, height: 844 })
    await assertNoSeriousAxe(page, "/account 1280px")
    await scrollAndCapture(page, "account-1280.png")

    // Click View order -> opens /order/order_* cleanly
    await page.getByTestId("account-view-order").first().click()
    await page.waitForURL("**/order/order_*")
    await expect(page.getByTestId("order-confirmation-page")).toBeVisible()

    // Back to /account -> click Reorder on personalised item -> opens product page with previous answers for confirmation (never adds straight to cart)
    await page.goto("/account", { waitUntil: "networkidle" })
    await page.getByTestId("reorder-personalised-btn").first().click()
    await page.waitForURL("**/*-p*?reorder=*")
    await expect(page.getByTestId("reorder-confirmation-banner")).toBeVisible()
    await expect(page.locator("pod-personalizer input[data-input]:visible").first()).toHaveValue(
      "Jordan Family"
    )
    await expect(page.getByTestId("cart-drawer")).toHaveCount(0)
  })
})
