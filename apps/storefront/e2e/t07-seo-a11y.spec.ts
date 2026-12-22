import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Page } from "@playwright/test"

async function assertNoSeriousOrCriticalA11yViolations(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).analyze()
  const seriousOrCritical = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical"
  )
  const details = seriousOrCritical
    .map(
      (v) =>
        `[${v.impact}] ${v.id}: ${v.help} (${v.nodes
          .slice(0, 3)
          .map((n) => n.target.join(" "))
          .join(", ")})`
    )
    .join("\n")
  expect(seriousOrCritical, `Axe violations on ${label}:\n${details}`).toEqual([])
}

async function firstProductHref(page: Page, shopPath: string): Promise<string> {
  await page.goto(shopPath, { waitUntil: "networkidle" })
  const href = await page.locator('[data-testid="product-card"] a').first().getAttribute("href")
  expect(href, `Expected product link on ${shopPath}`).toBeTruthy()
  return href!
}

async function extractJsonLdObjects(page: Page): Promise<Array<Record<string, unknown>>> {
  const texts = await page.locator('script[type="application/ld+json"]').allTextContents()
  return texts.map((t) => JSON.parse(t) as Record<string, unknown>)
}

test.describe("T07 SEO, sitemaps, structured data, static pages, and consent", () => {
  test("sitemaps and robots.txt match SEO contract", async ({ request }) => {
    const sitemapRes = await request.get("/sitemap.xml")
    expect(sitemapRes.status()).toBe(200)
    const sitemapXml = await sitemapRes.text()
    expect(sitemapXml).toContain("<sitemapindex")
    expect(sitemapXml).toContain("/sitemaps/products-0.xml")
    expect(sitemapXml).toContain("/sitemaps/categories.xml")
    expect(sitemapXml).toContain("/sitemaps/topics.xml")
    expect(sitemapXml).toContain("/sitemaps/static.xml")

    for (const child of [
      "/sitemaps/products-0.xml",
      "/sitemaps/categories.xml",
      "/sitemaps/topics.xml",
      "/sitemaps/static.xml",
    ]) {
      const childRes = await request.get(child)
      expect(childRes.status(), `Expected 200 for ${child}`).toBe(200)
      const body = await childRes.text()
      expect(body).toContain("<urlset")
      expect(body).toContain("<lastmod>")
    }

    const robotsRes = await request.get("/robots.txt")
    expect(robotsRes.status()).toBe(200)
    const robots = await robotsRes.text()
    expect(robots).toContain("Disallow: /checkout")
    expect(robots).toContain("Disallow: /cart")
    expect(robots).toContain("Disallow: /search")
    expect(robots).toContain("Disallow: /api/")
    expect(robots).toContain("Sitemap:")
  })

  test("validates JSON-LD on home, listing, and product pages and no fake reviews", async ({
    page,
  }) => {
    await page.goto("/", { waitUntil: "networkidle" })
    const homeLd = await extractJsonLdObjects(page)
    const org = homeLd.find((o) => o["@type"] === "Organization")
    const webSite = homeLd.find((o) => o["@type"] === "WebSite")
    expect(org).toBeTruthy()
    expect(org?.name).toBeTruthy()
    expect(webSite).toBeTruthy()
    expect((webSite?.potentialAction as Record<string, unknown>)?.["@type"]).toBe("SearchAction")

    await page.goto("/shop/mug", { waitUntil: "networkidle" })
    const listingLd = await extractJsonLdObjects(page)
    const listingCrumbs = listingLd.find((o) => o["@type"] === "BreadcrumbList")
    expect(listingCrumbs).toBeTruthy()
    expect(Array.isArray(listingCrumbs?.itemListElement)).toBe(true)

    const prodHref = await firstProductHref(page, "/shop/ornament")
    await page.goto(prodHref, { waitUntil: "networkidle" })
    const prodLd = await extractJsonLdObjects(page)
    const product = prodLd.find((o) => o["@type"] === "Product")
    expect(product).toBeTruthy()
    expect(product?.name).toBeTruthy()
    expect(product?.offers).toBeTruthy()
    // Never emit AggregateRating when there are 0 real (non-demo) reviews
    expect(product?.aggregateRating).toBeUndefined()

    // A product with zero reviews shows the T11 "Bought this item?" invite (never fake scores or AggregateRating)
    await page.goto("/shop/ornament", { waitUntil: "networkidle" })
    const unratedHref = await page
      .locator('[data-testid="product-card"] a[href^="/cookorn-ornament-p"]')
      .first()
      .getAttribute("href")
    if (unratedHref) {
      await page.goto(unratedHref, { waitUntil: "networkidle" })
      await expect(page.getByTestId("reviews-empty-invite")).toBeVisible()
      const unratedLd = await extractJsonLdObjects(page)
      const unratedProd = unratedLd.find((o) => o["@type"] === "Product")
      expect(unratedProd?.aggregateRating).toBeUndefined()
    }
  })

  test("all 6 static pages return 200 with 1 h1 and consent banner defaults to essential", async ({
    page,
  }) => {
    const eventsSent: string[] = []
    page.on("request", (req) => {
      if (req.url().includes("/api/events") && req.method() === "POST") {
        eventsSent.push(req.postData() || "")
      }
    })

    for (const slug of ["about", "shipping", "returns", "privacy", "terms", "contact"]) {
      const res = await page.goto(`/${slug}`, { waitUntil: "networkidle" })
      expect(res?.status(), `Static page /${slug}`).toBe(200)
      await expect(page.locator("h1")).toHaveCount(1)
    }

    // Consent banner defaults to essential only, so zero page_view events were fired yet
    expect(eventsSent.filter((b) => b.includes('"page_view"'))).toHaveLength(0)

    await expect(page.getByTestId("consent-banner")).toBeVisible()
    await page.getByTestId("consent-accept").click()
    await expect(page.getByTestId("consent-banner")).toHaveCount(0)

    await expect
      .poll(() => eventsSent.filter((b) => b.includes('"page_view"')).length, { timeout: 5000 })
      .toBeGreaterThanOrEqual(1)
  })
})

test.describe("T07 accessibility (axe + keyboard buy flow)", () => {
  test("axe finds zero serious or critical violations on home, listing, product, cart, and checkout", async ({
    page,
  }) => {
    // Home
    await page.goto("/", { waitUntil: "networkidle" })
    await assertNoSeriousOrCriticalA11yViolations(page, "Home /")

    // Listing
    await page.goto("/shop/mug", { waitUntil: "networkidle" })
    await assertNoSeriousOrCriticalA11yViolations(page, "Listing /shop/mug")

    // Product
    const hoodieHref = await firstProductHref(page, "/shop/hoodie")
    await page.goto(hoodieHref, { waitUntil: "networkidle" })
    await assertNoSeriousOrCriticalA11yViolations(page, `Product ${hoodieHref}`)

    // Add item so cart & checkout are populated
    await page.getByTestId("add-to-cart").click()
    await expect(page.getByTestId("cart-drawer")).toBeVisible({ timeout: 30_000 })

    // Cart
    await page.goto("/cart", { waitUntil: "networkidle" })
    await assertNoSeriousOrCriticalA11yViolations(page, "Cart /cart")

    // Checkout
    await page.goto("/checkout", { waitUntil: "networkidle" })
    await expect(page.getByTestId("checkout-step-1")).toBeVisible()
    await assertNoSeriousOrCriticalA11yViolations(page, "Checkout /checkout")
  })

  test("full buy flow is completable with keyboard only", async ({ page }) => {
    // Dismiss consent banner cleanly via keyboard
    const hoodieHref = await firstProductHref(page, "/shop/hoodie")
    await page.goto(hoodieHref, { waitUntil: "networkidle" })

    const essentialBtn = page.getByTestId("consent-essential")
    if (await essentialBtn.isVisible()) {
      await essentialBtn.focus()
      await page.keyboard.press("Enter")
      await expect(page.getByTestId("consent-banner")).toHaveCount(0)
    }

    // Select size L via keyboard focus + Space
    const sizeL = page.getByTestId("option-group-size").getByRole("radio", { name: /^L\b/ })
    await sizeL.focus()
    await page.keyboard.press("Space")
    await expect(sizeL).toHaveAttribute("aria-checked", "true")

    // Activate Add to cart via keyboard Enter
    const addBtn = page.getByTestId("add-to-cart")
    await addBtn.focus()
    await page.keyboard.press("Enter")
    await expect(page.getByTestId("cart-drawer")).toBeVisible({ timeout: 30_000 })

    // Proceed to checkout via keyboard Enter
    const checkoutLink = page.getByTestId("drawer-checkout")
    await checkoutLink.focus()
    await page.keyboard.press("Enter")
    await page.waitForURL("**/checkout")
    await expect(page.getByTestId("checkout-step-1")).toBeVisible()

    // Fill contact & address fields via keyboard
    await page.getByTestId("checkout-email").focus()
    await page.keyboard.type(`keyboard-${Date.now()}@example.com`)

    await page.getByTestId("checkout-first-name").focus()
    await page.keyboard.type("Jamie")
    await page.getByTestId("checkout-last-name").focus()
    await page.keyboard.type("Taylor")
    await page.getByTestId("checkout-address1").focus()
    await page.keyboard.type("420 Oak Avenue")
    await page.getByTestId("checkout-city").focus()
    await page.keyboard.type("Anchorage")

    // Choose state using custom ARIA Listbox via keyboard only
    const stateBtn = page.locator('[data-testid="checkout-state"] button[aria-haspopup="listbox"]')
    await stateBtn.focus()
    await page.keyboard.press("Enter")
    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("Enter")

    await page.getByTestId("checkout-postal").focus()
    await page.keyboard.type("99501")

    // Submit Step 1 via keyboard Enter
    const step1Btn = page.getByTestId("step1-continue")
    await step1Btn.focus()
    await page.keyboard.press("Enter")
    await expect(page.getByTestId("checkout-step-2")).toBeVisible()

    // Submit Step 2 via keyboard Enter
    const step2Btn = page.getByTestId("step2-continue")
    await step2Btn.focus()
    await page.keyboard.press("Enter")
    await expect(page.getByTestId("checkout-step-3")).toBeVisible()

    // Place order via keyboard Enter
    const placeBtn = page.getByTestId("place-order-btn")
    await placeBtn.focus()
    await page.keyboard.press("Enter")
    await page.waitForURL("**/order/**")
    await expect(page.locator("h1")).toBeVisible()
  })
})
