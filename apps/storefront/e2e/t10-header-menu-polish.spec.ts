import AxeBuilder from "@axe-core/playwright"
import { expect, test } from "@playwright/test"

test.describe("T10 header, mega menu, trending chips, phone drawer, and /create", () => {
  test("desktop 1280px: mega menu click, keyboard arrows, Escape close, featured tile, trending chip, Track order, Reviews, and /create", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto("/", { waitUntil: "networkidle" })

    const header = page.getByTestId("site-header")

    // Accent trust strip with bold leads & icons
    await expect(page.getByTestId("trust-strip")).toContainText("Printed in the US")
    await expect(page.getByTestId("trust-strip")).toContainText("Live preview")
    await expect(page.getByTestId("trust-strip")).toContainText("30-day reprint or refund")

    // Track order link in header reaches /track-order
    const trackOrderLink = header.getByTestId("header-track-order")
    await expect(trackOrderLink).toBeVisible()
    await expect(trackOrderLink).toContainText("Track order")

    // Trending chips under search box
    const trendingBar = header.getByTestId("trending-chips")
    await expect(trendingBar).toBeVisible()
    await expect(trendingBar).toContainText("Trending:")

    // Reviews link visible when >= 3 approved reviews exist (seeded by T09b)
    await expect(header.getByTestId("header-reviews-link")).toBeVisible()

    // Open mega menu by click -> panel is a nav landmark with headings + dim overlay + <= 2 featured tiles
    const giftsBtn = header.getByRole("button", { name: "Personalized gifts" })
    await giftsBtn.click()
    const megaMenu = page.getByTestId("mega-menu")
    await expect(megaMenu).toBeVisible()
    await expect(page.getByTestId("mega-menu-overlay")).toBeVisible()
    await expect(megaMenu.getByRole("heading", { name: "Product types" })).toBeVisible()
    await expect(megaMenu.getByRole("heading", { name: "By recipient" })).toBeVisible()
    await expect(megaMenu.getByRole("heading", { name: "Featured" })).toBeVisible()

    const featuredTiles = megaMenu.getByTestId("mega-featured-tile")
    const featuredCount = await featuredTiles.count()
    expect(featuredCount).toBeGreaterThanOrEqual(1)
    expect(featuredCount).toBeLessThanOrEqual(2)

    // Axe audit with mega menu open
    const axeOpen = await new AxeBuilder({ page }).analyze()
    const severeOpen = axeOpen.violations.filter(
      (v) => v.impact === "serious" || v.impact === "critical"
    )
    expect(severeOpen).toEqual([])

    // Close with Escape -> focus returns to trigger
    await page.keyboard.press("Escape")
    await expect(megaMenu).toHaveCount(0)
    await expect(giftsBtn).toBeFocused()

    // Keyboard arrow navigation between top items & keyboard open via ArrowDown
    await page.keyboard.press("ArrowRight")
    const secondItemFocused = await page.evaluate(() => document.activeElement?.textContent?.trim())
    expect(secondItemFocused).toBeTruthy()
    expect(secondItemFocused).not.toBe("Personalized gifts")

    await page.keyboard.press("ArrowLeft")
    await expect(giftsBtn).toBeFocused()
    await page.keyboard.press("ArrowDown")
    await expect(page.getByTestId("mega-menu")).toBeVisible()

    // Click a featured tile link inside mega menu -> navigates to product page
    const firstFeaturedHref = await page
      .getByTestId("mega-menu")
      .getByTestId("mega-featured-tile")
      .first()
      .getAttribute("href")
    expect(firstFeaturedHref).toBeTruthy()
    await page.getByTestId("mega-menu").getByTestId("mega-featured-tile").first().click()
    await page.waitForURL(new RegExp(firstFeaturedHref!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))

    // Click a trending chip under search box
    await page.goto("/", { waitUntil: "networkidle" })
    const firstChip = page.getByTestId("trending-chips").locator("a").first()
    const chipHref = await firstChip.getAttribute("href")
    expect(chipHref).toBeTruthy()
    await firstChip.click()
    await expect(page).toHaveURL(new RegExp(chipHref!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))

    // Click Track order in header
    await page.getByTestId("header-track-order").click()
    await expect(page).toHaveURL(/\/track-order/)

    // Click Create your own pill -> /create lists personalisable product types with starting prices
    await page.getByTestId("header-create-btn").click()
    await expect(page).toHaveURL(/\/create/)
    await expect(page).toHaveTitle(/Create your own/)
    await expect(page.locator("h1")).toContainText("Create your own")
    const createCards = page.getByTestId("create-type-card")
    expect(await createCards.count()).toBeGreaterThanOrEqual(4)
    await expect(page.getByTestId("create-type-price").first()).toContainText(/From \$\d+\.\d{2}/)

    // Axe audit on /create
    const axeCreate = await new AxeBuilder({ page }).analyze()
    const severeCreate = axeCreate.violations.filter(
      (v) => v.impact === "serious" || v.impact === "critical"
    )
    expect(severeCreate).toEqual([])

    // Footer trust row + Track order link
    await expect(page.getByTestId("footer-trust-row")).toBeVisible()
    await expect(page.getByTestId("site-footer").getByRole("link", { name: "Track order" }).first()).toBeVisible()
  })

  test("mobile 390px: phone drawer accordions, 2-up featured tiles, pinned actions, trending chips, and /create", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto("/", { waitUntil: "networkidle" })

    // On phone, trending chips stay hidden until the search field is focused (header stays compact <= 132px)
    await expect(page.getByTestId("trending-chips")).toBeHidden()
    const searchInput = page.locator('[data-testid="site-search"] input[type="search"]')
    await searchInput.focus()
    await expect(page.getByTestId("trending-chips")).toBeVisible()
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth
    )
    expect(overflow).toBe(false)

    // Header Track order icon works on phone
    await expect(page.getByTestId("header-track-order")).toBeVisible()

    // Open phone drawer
    await page.getByTestId("menu-open").click()
    const drawer = page.getByTestId("mobile-menu-drawer")
    await expect(drawer).toBeVisible()

    // First accordion expanded by default with featured tiles at top
    const giftsAccordion = drawer.getByTestId("drawer-accordion-personalized-gifts")
    await expect(giftsAccordion).toHaveAttribute("aria-expanded", "true")
    await expect(drawer.getByTestId("drawer-featured-tiles")).toBeVisible()

    // Toggle another group accordion (Home decor)
    const homeAccordion = drawer.getByTestId("drawer-accordion-home-decor")
    await expect(homeAccordion).toHaveAttribute("aria-expanded", "false")
    await homeAccordion.click()
    await expect(homeAccordion).toHaveAttribute("aria-expanded", "true")
    await expect(giftsAccordion).toHaveAttribute("aria-expanded", "false")

    // Pinned bottom actions: Track order and Create your own
    await expect(drawer.getByTestId("drawer-track-order")).toBeVisible()
    await expect(drawer.getByTestId("drawer-create-own")).toBeVisible()
    await drawer.getByTestId("drawer-create-own").click()
    await expect(page).toHaveURL(/\/create/)
    await expect(page.getByTestId("create-type-card").first()).toBeVisible()
  })
})
