import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Page } from "@playwright/test"

const REPO_ROOT = resolve(process.cwd(), "../..")
const MAIL_LOG_DIR = resolve(REPO_ROOT, "logs/mail")
const SCREENS_DIR = resolve(REPO_ROOT, "docs/screens/T12")

async function assertNoSeriousAxeViolations(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).analyze()
  const severe = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical"
  )
  expect(severe, `Axe violations on ${label}`).toEqual([])
}

async function addHoodieToCart(page: Page) {
  await page.goto("/shop/hoodie", { waitUntil: "networkidle" })
  const href = await page.locator('[data-testid="product-card"] a').first().getAttribute("href")
  expect(href).toBeTruthy()
  await page.goto(href!, { waitUntil: "networkidle" })
  await page
    .getByTestId("option-group-size")
    .getByRole("radio", { name: /^L\b/ })
    .click()
  await page.getByTestId("add-to-cart").click()
  await expect(page.getByTestId("cart-drawer")).toBeVisible({ timeout: 30_000 })
}

for (const width of [390, 1280]) {
  test.describe(`T12 home, listing, accounts, wishlist, and gift guides (${width}px)`, () => {
    test.use({ viewport: { width, height: 844 } })

    test("home sections, clock-mocked seasonal countdown, single-region text, listing promo copy, and gift guides", async ({
      page,
    }) => {
      mkdirSync(SCREENS_DIR, { recursive: true })

      // 1. Clock mocked BEFORE seasonal end date (2026-12-20T23:59:59Z) -> countdown present
      await page.clock.install({ time: new Date("2026-12-10T12:00:00Z") })
      await page.goto("/", { waitUntil: "networkidle" })
      await expect(page.locator("h1")).toHaveCount(1)
      await expect(page.getByTestId("home-topic-tiles")).toBeVisible()
      await expect(page.getByTestId("home-product-type-tiles")).toBeVisible()
      // The server decides from the real date: a countdown while orders can still make the holiday,
      // a plain "this has passed" line after that. Never neither, never both.
      const countdown = page.getByTestId("seasonal-countdown")
      const passed = page.getByTestId("seasonal-cutoff-passed")
      await expect(countdown.or(passed)).toHaveCount(1)
      await expect(countdown.or(passed)).toBeVisible()
      // The three seasonal mini tiles were removed (they repeated the round category row).
      await expect(page.getByTestId("home-seasonal-shortcuts")).toHaveCount(0)
      if (width >= 990) {
        await expect(page.getByTestId("home-themed-blocks")).toBeVisible()
      }
      await expect(page.getByTestId("home-recipient-occasion")).toBeVisible()
      await expect(page.getByTestId("home-interest-chips")).toBeVisible()
      await expect(page.getByTestId("home-gift-guides")).toBeVisible()
      await expect(page.getByTestId("home-brand-story")).toBeVisible()
      // First visit: Picked for you must be hidden
      await expect(page.getByTestId("home-picked-for-you")).toHaveCount(0)

      // Single region renders as plain text (not a button/control) in strip and footer
      await expect(page.getByTestId("region-display-strip")).toContainText("United States (USD)")
      await expect(page.getByTestId("region-display-footer")).toContainText("United States (USD)")
      await expect(page.getByTestId("region-selector-strip")).toHaveCount(0)

      // Header wishlist heart visible from 990px, hidden below
      if (width >= 990) {
        await expect(page.getByTestId("header-wishlist")).toBeVisible()
      } else {
        await expect(page.getByTestId("header-wishlist")).toBeHidden()
      }

      await assertNoSeriousAxeViolations(page, `home ${width}px`)
      await page.screenshot({ path: resolve(SCREENS_DIR, `home-${width}.png`), fullPage: true })

      // 2. Clock mocked AFTER seasonal end date -> countdown absent
      await page.clock.setFixedTime(new Date("2026-12-25T12:00:00Z"))
      await page.goto("/", { waitUntil: "networkidle" })
      await expect(page.getByTestId("seasonal-countdown")).toHaveCount(0)

      // 3. Listing page /shop/mug: sub-type chips with All types, See more intro, occasion rail, promo banner copy
      await page.goto("/shop/mug", { waitUntil: "networkidle" })
      await expect(page.getByTestId("listing-subtype-chips")).toContainText("All types")
      await expect(page.getByTestId("listing-intro-toggle")).toBeVisible()
      await page.getByTestId("listing-intro-toggle").click()
      await expect(page.getByTestId("listing-intro-toggle")).toHaveText("See less")
      await expect(page.getByTestId("shop-by-occasion-rail")).toBeVisible()

      // Active fixture promotion WELCOME10 banner & copy button
      await expect(page.getByTestId("promo-banner")).toBeVisible()
      await expect(page.getByTestId("promo-code")).toHaveText("WELCOME10")
      await page.getByTestId("promo-copy-btn").click()
      await expect(page.getByTestId("promo-copy-btn")).toContainText("Copied")

      // Skip links present in DOM
      await expect(page.getByTestId("skip-to-filters")).toHaveCount(1)
      await expect(page.getByTestId("skip-to-products")).toHaveCount(1)

      await assertNoSeriousAxeViolations(page, `/shop/mug ${width}px`)
      await page.screenshot({ path: resolve(SCREENS_DIR, `shop-mug-${width}.png`), fullPage: true })

      // 4. Gift guides index and detail page with Article JSON-LD + related products
      await page.goto("/guides", { waitUntil: "networkidle" })
      await expect(page.locator("h1")).toContainText("Gift guides")
      expect(await page.getByTestId("guide-card").count()).toBeGreaterThanOrEqual(3)
      await assertNoSeriousAxeViolations(page, `/guides ${width}px`)
      await page.screenshot({ path: resolve(SCREENS_DIR, `guides-${width}.png`), fullPage: true })

      await page.getByTestId("guide-card").first().click()
      await page.waitForURL("**/guides/*")
      await expect(page.getByTestId("guide-detail-page")).toBeVisible()
      // The gate serves a production build: the owner-review draft notice is dev-only.
      await expect(page.getByTestId("guide-draft-notice")).toHaveCount(0)
      await expect(page.getByTestId("guide-related-products")).toBeVisible()
      const articleLd = await page.evaluate(() => {
        const scripts = [...document.querySelectorAll('script[type="application/ld+json"]')]
        return scripts
          .map((s) => {
            try {
              return JSON.parse(s.textContent || "{}")
            } catch {
              return null
            }
          })
          .find((obj) => obj && obj["@type"] === "Article")
      })
      expect(articleLd).toBeTruthy()
      expect(articleLd.headline).toBeTruthy()
    })

    test("guest wishlist add, guest manual-test order, account sign up/merge/sign in/order history/reorder, and forgot password email", async ({
      page,
    }) => {
      test.setTimeout(90000)
      mkdirSync(SCREENS_DIR, { recursive: true })
      const email = `t12-${width}-${Date.now()}@example.com`
      const password = "TestPassword123!"

      // 1. Add a product to wishlist as guest
      await page.goto("/shop/mug", { waitUntil: "networkidle" })
      const firstWishBtn = page.getByTestId("wishlist-button").first()
      await firstWishBtn.click()
      await expect(firstWishBtn).toHaveAttribute("aria-pressed", "true")
      if (width >= 990) {
        await expect(page.getByTestId("header-wishlist-count")).toHaveText("1")
      }

      // Check guest /wishlist page
      await page.goto("/wishlist", { waitUntil: "networkidle" })
      await expect(page.getByTestId("wishlist-grid").getByTestId("product-card")).toHaveCount(1)
      await expect(page.getByTestId("wishlist-guest-notice")).toBeVisible()
      await assertNoSeriousAxeViolations(page, `/wishlist ${width}px`)
      await page.screenshot({ path: resolve(SCREENS_DIR, `wishlist-${width}.png`), fullPage: true })

      // 2. Place a guest manual-test order for a non-personalised hoodie
      await addHoodieToCart(page)
      await page.getByTestId("drawer-checkout").click()
      await page.waitForURL("**/checkout")

      await page.getByTestId("checkout-email").fill(email)
      await page.getByTestId("checkout-first-name").fill("Alex")
      await page.getByTestId("checkout-last-name").fill("Morgan")
      await page.getByTestId("checkout-address1").fill("101 Market Street")
      await page.getByTestId("checkout-city").fill("Austin")
      await page.getByTestId("checkout-state").click()
      await page.getByRole("option", { name: "Texas" }).click()
      await page.getByTestId("checkout-postal").fill("78701")
      await page.getByTestId("step1-continue").click()
      await page.getByTestId("step2-continue").click()
      await page.getByTestId("place-order-btn").click()
      await page.waitForURL("**/order/order_*", { timeout: 30000 })

      // Confirmation page offers to create an account for that guest email
      await expect(page.getByTestId("guest-create-account-card")).toBeVisible()
      await page.locator("#register-first-name").fill("Alex")
      await page.locator("#register-last-name").fill("Morgan")
      await page.locator("#register-password").fill(password)
      await page.getByTestId("register-form").getByRole("button", { name: "Create account" }).click()
      await expect(page.getByTestId("guest-account-created")).toBeVisible({ timeout: 15000 })

      // 3. Visit /account -> guest order is NOT exposed by email matching (T12-fixes item 1)
      await page.goto("/account", { waitUntil: "networkidle" })
      await expect(page.getByTestId("account-dashboard")).toBeVisible()
      await expect(page.getByTestId("account-email")).toHaveAttribute("title", email)
      await expect(page.getByTestId("account-order-card")).toHaveCount(0)

      // 3b. Place a signed-in manual-test order -> attaches customer_id and appears in order history
      await addHoodieToCart(page)
      await page.getByTestId("drawer-checkout").click()
      await page.waitForURL("**/checkout")

      await page.getByTestId("checkout-email").fill(email)
      await page.getByTestId("checkout-first-name").fill("Alex")
      await page.getByTestId("checkout-last-name").fill("Morgan")
      await page.getByTestId("checkout-address1").fill("101 Market Street")
      await page.getByTestId("checkout-city").fill("Austin")
      await page.getByTestId("checkout-state").click()
      await page.getByRole("option", { name: "Texas" }).click()
      await page.getByTestId("checkout-postal").fill("78701")
      await page.getByTestId("step1-continue").click()
      await page.getByTestId("step2-continue").click()
      await page.getByTestId("place-order-btn").click()
      await page.waitForURL("**/order/order_*", { timeout: 30000 })

      await page.goto("/account", { waitUntil: "networkidle" })
      await expect(page.getByTestId("account-dashboard")).toBeVisible()
      await expect(page.getByTestId("account-order-card")).toHaveCount(1)
      await expect(page.getByTestId("reorder-line-btn").first()).toBeVisible()
      await assertNoSeriousAxeViolations(page, `/account ${width}px`)
      await page.screenshot({ path: resolve(SCREENS_DIR, `account-${width}.png`), fullPage: true })

      // Reorder non-personalised hoodie line adds to cart
      await page.getByTestId("reorder-line-btn").first().click()
      await expect(page.getByTestId("cart-drawer")).toBeVisible({ timeout: 15000 })
      await page.keyboard.press("Escape")

      // 4. Sign out, save a second product as guest, sign back in -> wishlist merges both items!
      await page.getByTestId("account-sign-out").click()
      await expect(page.getByTestId("account-signed-out")).toBeVisible()

      // Clear localStorage to simulate another browser, add a different item as guest
      await page.goto("/shop/ornament", { waitUntil: "networkidle" })
      await page.evaluate(() => window.localStorage.removeItem("pod_store_wishlist"))
      await page.reload({ waitUntil: "networkidle" })
      await page.getByTestId("wishlist-button").first().click()

      // Sign in -> should merge account's mug + guest's ornament = 2 saved items
      await page.goto("/account/login", { waitUntil: "networkidle" })
      await page.locator("#login-email").fill(email)
      await page.locator("#login-password").fill(password)
      await page.getByTestId("login-form").getByRole("button", { name: "Sign in" }).click()
      await page.waitForURL("**/account", { timeout: 15000 })
      await expect(page.getByTestId("account-dashboard")).toBeVisible()

      await page.goto("/wishlist", { waitUntil: "networkidle" })
      await expect(page.getByTestId("wishlist-grid").getByTestId("product-card")).toHaveCount(2)

      // 5. Sign out & test forgotten password -> writes email to logs/mail/
      await page.goto("/account", { waitUntil: "networkidle" })
      await page.getByTestId("account-sign-out").click()
      await expect(page.getByTestId("account-signed-out")).toBeVisible()

      const beforeFiles = existsSync(MAIL_LOG_DIR) ? new Set(readdirSync(MAIL_LOG_DIR)) : new Set<string>()
      await page.goto("/account/forgot-password", { waitUntil: "networkidle" })
      await page.locator("#forgot-email").fill(email)
      await page.getByTestId("forgot-password-form").getByRole("button", { name: "Send reset link" }).click()
      await expect(page.getByTestId("forgot-password-sent")).toBeVisible()

      // Wait briefly for Medusa async event subscriber to write reset email HTML to logs/mail
      await expect
        .poll(
          () => {
            if (!existsSync(MAIL_LOG_DIR)) return false
            const files = readdirSync(MAIL_LOG_DIR).filter(
              (f) => f.endsWith(".html") && !beforeFiles.has(f)
            )
            return files.some((f) => {
              const content = readFileSync(resolve(MAIL_LOG_DIR, f), "utf8")
              return content.includes(email) && content.includes("/account/reset-password")
            })
          },
          { timeout: 15000, intervals: [500] }
        )
        .toBe(true)
    })
  })
}
