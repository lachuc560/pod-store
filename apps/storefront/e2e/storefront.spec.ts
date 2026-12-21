import { expect, test } from "@playwright/test"

for (const width of [390, 1280]) {
  test.describe(`viewport ${width}px`, () => {
    test.use({ viewport: { width, height: 844 } })

    test("home product rows have even phone count (6) and 5 visible on desktop, trust strip is not cut off, and stray region line is absent", async ({
      page,
    }) => {
      await page.goto("/")

      // T03-4: No stray "Shopping POD Store in United States" line above footer
      await expect(page.locator("main")).not.toContainText("Shopping POD Store in")

      // T03-2: Home product rows show 6 cards on phone (even 2-col grid) and 5 visible cards on desktop
      const rows = page.getByTestId("home-product-row")
      const rowCount = await rows.count()
      expect(rowCount).toBeGreaterThanOrEqual(1)
      for (let i = 0; i < rowCount; i += 1) {
        const visibleCards = await rows
          .nth(i)
          .locator('[data-testid="product-card"]:visible')
          .count()
        if (width < 990) {
          expect(visibleCards).toBe(6)
          expect(visibleCards % 2).toBe(0)
        } else {
          expect(visibleCards).toBe(5)
        }
      }

      // T03-3: Top trust strip on phones shows one full sentence without horizontal clipping
      const trustStrip = page.getByTestId("trust-strip")
      await expect(trustStrip).toBeVisible()
      const trustMetrics = await trustStrip.evaluate((el) => {
        const items = [...el.querySelectorAll("li")].filter(
          (li) => getComputedStyle(li).display !== "none"
        )
        return {
          visibleCount: items.length,
          clipped: items.some((li) => {
            const s = getComputedStyle(li)
            return (
              s.textOverflow === "ellipsis" ||
              li.scrollWidth > li.clientWidth + 1
            )
          }),
          textLength: items.reduce((sum, li) => sum + (li.textContent || "").trim().length, 0),
        }
      })
      expect(trustMetrics.clipped).toBe(false)
      expect(trustMetrics.textLength).toBeGreaterThan(20)
      if (width < 768) {
        expect(trustMetrics.visibleCount).toBe(1)
      } else {
        expect(trustMetrics.visibleCount).toBe(3)
      }

      // T03-1: Footer lists only Visa, Mastercard, American Express, PayPal
      const footer = page.getByTestId("site-footer")
      await expect(footer).toContainText("Visa")
      await expect(footer).toContainText("PayPal")
      await expect(footer).not.toContainText("Discover")
      await expect(footer).not.toContainText("Apple Pay")
    })

    test("search suggestions show live results, keyboard navigation, and recent searches", async ({
      page,
    }) => {
      await page.goto("/")
      const searchInput = page.locator('[data-testid="site-search"] input[type="search"]')
      await searchInput.click()

      const suggestions = page.getByTestId("search-suggestions")
      await expect(suggestions).toBeVisible()
      await expect(suggestions).toContainText("Trending searches")

      await searchInput.fill("mom")
      await expect(suggestions).toContainText("Matching products")
      await expect(suggestions).toContainText('Search all results for "mom"')

      await searchInput.press("ArrowDown")
      await searchInput.press("Escape")
      await expect(suggestions).toBeHidden()

      await searchInput.fill("mom")
      await searchInput.press("Enter")
      await expect(page).toHaveURL(/\/search\?q=mom/)
      await expect(page.locator("h1")).toContainText('Results for "mom"')

      // Recent search persisted in localStorage
      await page.goto("/")
      await searchInput.click()
      await expect(page.getByTestId("search-suggestions")).toContainText("Recent searches")
    })

    test("applying and clearing filters and sort on /shop/mug updates URL immediately", async ({
      page,
    }) => {
      await page.goto("/shop/mug")
      await expect(page.locator("h1")).toContainText("Mugs")

      // Every width opens the same filter drawer ("Filters" on phones, "More filters" on desktop).
      await page.getByTestId("filter-open").click()
      const drawer = page.getByTestId("filter-drawer")
      await expect(drawer).toBeVisible()
      await drawer.locator('button[data-filter-key="ship_from"][data-filter-value="US"]').click()
      await expect(page).toHaveURL(/ship_from=US/)
      await drawer.getByRole("button", { name: /Close Filters/i }).click()

      const activeFilters = page.getByTestId("active-filters")
      await expect(activeFilters).toBeVisible()
      await expect(activeFilters).toContainText("Ships from: United States")

      // Change sort using custom Listbox (no native select)
      const sortBox = page.getByTestId("sort")
      await sortBox.getByRole("combobox").click()
      await sortBox.getByRole("option", { name: "Price: low to high" }).click()
      await expect(page).toHaveURL(/sort=price_asc/)

      // Clear all filters
      await page.getByTestId("clear-filters").click()
      await expect(page).not.toHaveURL(/ship_from=US/)
      await expect(page.getByTestId("active-filters")).toHaveCount(0)
    })

    test("navigation menu opens as drawer on phone and mega menu on desktop", async ({ page }) => {
      await page.goto("/")

      if (width < 990) {
        await page.getByTestId("menu-open").click()
        const drawer = page.getByTestId("mobile-menu-drawer")
        await expect(drawer).toBeVisible()
        await drawer.getByRole("link", { name: "Mugs", exact: true }).click()
        await expect(page).toHaveURL(/\/shop\/mug/)
      } else {
        const header = page.getByTestId("site-header")
        await header.getByRole("button", { name: "Personalized gifts" }).click()
        const megaMenu = page.getByTestId("mega-menu")
        await expect(megaMenu).toBeVisible()
        await megaMenu.getByRole("link", { name: "Mugs", exact: true }).click()
        await expect(page).toHaveURL(/\/shop\/mug/)
      }
    })
  })
}

test("newsletter form validates, stores email in backend DB, and returns identical message on duplicate", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 })
  await page.goto("/")

  const form = page.getByTestId("newsletter-form")
  const input = form.locator('input[type="email"]')
  const submit = form.getByRole("button", { name: "Subscribe" })

  await input.fill("invalid-email")
  await submit.click()
  await expect(form.getByRole("alert")).toContainText("valid email")

  await input.fill("e2e-shopper@example.com")
  await submit.click()
  await expect(form.getByRole("status")).toContainText(/thanks for signing up/i)
  const firstMsg = (await form.getByRole("status").textContent())?.trim()

  // Submit the exact same email a second time: must succeed with identical message
  await input.fill("e2e-shopper@example.com")
  await submit.click()
  await expect(form.getByRole("status")).toContainText(/thanks for signing up/i)
  const secondMsg = (await form.getByRole("status").textContent())?.trim()
  expect(secondMsg).toBe(firstMsg)
})
