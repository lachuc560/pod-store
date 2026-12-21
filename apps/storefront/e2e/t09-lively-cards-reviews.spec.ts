import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { expect, test } from "@playwright/test"

const BACKEND_URL = (process.env.MEDUSA_BACKEND_URL || "http://localhost:59000").replace(/\/+$/, "")

function readBackendEnv(key: string): string {
  if (process.env[key]) return process.env[key]!
  const envPath = resolve(process.cwd(), "../backend/.env")
  if (!existsSync(envPath)) return ""
  const lines = readFileSync(envPath, "utf8").split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#")) continue
    const idx = trimmed.indexOf("=")
    if (idx <= 0) continue
    if (trimmed.slice(0, idx).trim() === key) {
      return trimmed
        .slice(idx + 1)
        .trim()
        .replace(/^['"]|['"]$/g, "")
    }
  }
  return ""
}

async function getAdminToken(): Promise<string> {
  const email = readBackendEnv("MEDUSA_ADMIN_EMAIL")
  const password = readBackendEnv("MEDUSA_ADMIN_PASSWORD")
  expect(email, "MEDUSA_ADMIN_EMAIL must be configured").toBeTruthy()
  expect(password, "MEDUSA_ADMIN_PASSWORD must be configured").toBeTruthy()

  const res = await fetch(`${BACKEND_URL}/auth/user/emailpass`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  })
  expect(res.status, "Admin login should succeed").toBe(200)
  const payload = (await res.json()) as { token?: string }
  expect(payload.token).toBeTruthy()
  return payload.token!
}

test.describe("T09 lively product cards and real social proof", () => {
  test("desktop 1280px: hover reveals second image and Personalize CTA that focuses personalizer", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto("/shop/mug", { waitUntil: "networkidle" })

    // Listing liveliness: factual strip & quick occasion chips with thumbnails
    await expect(page.getByTestId("listing-facts-strip")).toBeVisible()
    await expect(page.getByTestId("occasion-quick-chips")).toBeVisible()

    const firstCard = page.getByTestId("product-card").first()
    await expect(firstCard).toBeVisible()

    // Delivery promise replaces plain Ships from US when estimate exists
    await expect(firstCard.getByTestId("card-delivery-promise")).toBeVisible()
    await expect(firstCard.getByTestId("card-delivery-promise")).toContainText(/Arrives by/i)

    const hoverImg = firstCard.getByTestId("card-hover-image")
    const personaliseCta = firstCard.getByTestId("card-personalise-cta")
    await expect(hoverImg).toHaveCount(1)
    await expect(personaliseCta).toHaveCount(1)

    // Before hover, opacity is 0
    const beforeOpacity = await personaliseCta.evaluate((el) => getComputedStyle(el).opacity)
    expect(Number(beforeOpacity)).toBe(0)

    // Hover card -> hover image and Personalise CTA become visible
    await firstCard.hover()
    await expect
      .poll(async () => Number(await hoverImg.evaluate((el) => getComputedStyle(el).opacity)), {
        timeout: 3000,
      })
      .toBeGreaterThan(0.9)
    await expect
      .poll(
        async () => Number(await personaliseCta.evaluate((el) => getComputedStyle(el).opacity)),
        { timeout: 3000 }
      )
      .toBeGreaterThan(0.9)

    // Click Personalise -> navigates to product page with #personalise and focuses personaliser input
    await personaliseCta.click()
    await page.waitForURL(/#personalise$/, { timeout: 15000 })
    await expect(page.locator("pod-personalizer")).toBeVisible({ timeout: 15000 })
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const el = document.activeElement
            return Boolean(el && el.closest("pod-personalizer"))
          }),
        { timeout: 10000 }
      )
      .toBe(true)
  })

  test("mobile 390px: hover image and Personalize CTA do not appear", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto("/shop/mug", { waitUntil: "networkidle" })

    const firstCard = page.getByTestId("product-card").first()
    await expect(firstCard).toBeVisible()

    const hoverImgDisplay = await firstCard
      .getByTestId("card-hover-image")
      .evaluate((el) => getComputedStyle(el).display)
    const ctaDisplay = await firstCard
      .getByTestId("card-personalise-cta")
      .evaluate((el) => getComputedStyle(el).display)

    expect(hoverImgDisplay).toBe("none")
    expect(ctaDisplay).toBe("none")
  })

  test("wishlist button persists filled pressed state across reload", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto("/shop/mug", { waitUntil: "networkidle" })

    const wishlistBtn = page.getByTestId("product-card").first().getByTestId("wishlist-button")
    await expect(wishlistBtn).toHaveAttribute("aria-pressed", "false")

    await wishlistBtn.click()
    await expect(wishlistBtn).toHaveAttribute("aria-pressed", "true")
    await expect(wishlistBtn.locator("svg")).toHaveAttribute("fill", "currentColor")

    await page.reload({ waitUntil: "networkidle" })
    const reloadedBtn = page.getByTestId("product-card").first().getByTestId("wishlist-button")
    await expect(reloadedBtn).toHaveAttribute("aria-pressed", "true")
    await expect(reloadedBtn.locator("svg")).toHaveAttribute("fill", "currentColor")

    // Toggle back off so storage is clean
    await reloadedBtn.click()
    await expect(reloadedBtn).toHaveAttribute("aria-pressed", "false")
  })

  test("fixture review approved via API makes one mug card show stars, aligns siblings, and cleans up", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    const token = await getAdminToken()
    const uniqueRef = `T09-E2E-${Date.now()}`
    let createdReviewId: string | null = null

    try {
      // Create a pending review on garden-mug
      const createRes = await fetch(`${BACKEND_URL}/admin/reviews`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          design_uid: "garden",
          template: "mug",
          rating: 5,
          title: "Vibrant wildflower print",
          body: "Ordered for mom and the names printed sharply on the ceramic mug.",
          author_name: "Hannah Clark",
          date: "2026-11-28",
          source: "Etsy",
          external_id: uniqueRef,
          order_ref: uniqueRef,
          photo: "/img/garden-sales.jpg",
          approve: false,
        }),
      })
      expect(createRes.status).toBe(201)
      const createBody = (await createRes.json()) as { review: { id: string; product_handle: string } }
      createdReviewId = createBody.review.id
      expect(createdReviewId).toBeTruthy()

      // Approve review via moderation API (triggers Meilisearch sync + storefront tag revalidation)
      const modRes = await fetch(`${BACKEND_URL}/admin/reviews/${createdReviewId}/moderate`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ status: "approved", moderation_note: "T09 e2e fixture" }),
      })
      expect(modRes.status).toBe(200)

      // Check /shop/mug: rated card shows stars with exact aria-label, unrated siblings align via spacer
      await page.goto("/shop/mug", { waitUntil: "networkidle" })
      const ratedCard = page
        .getByTestId("product-card")
        .filter({ has: page.locator('a[href^="/garden-mug-p"]') })
        .first()
      await expect(ratedCard).toBeVisible()
      const ratingEl = ratedCard.getByTestId("product-rating")
      await expect(ratingEl).toBeVisible()
      await expect(ratingEl).toHaveAttribute("aria-label", "5.0 out of 5 from 1 review")
      await expect(page.getByTestId("rating-spacer").first()).toHaveCount(1)

      // Check product page shows customer photos row and Imported review (Etsy) label
      const prodHref = await ratedCard.locator("a").first().getAttribute("href")
      expect(prodHref).toBeTruthy()
      await page.goto(prodHref!, { waitUntil: "networkidle" })
      await expect(page.getByTestId("product-reviews")).toBeVisible()
      await expect(page.getByTestId("customer-photos-row")).toBeVisible()
      await expect(page.getByTestId("review-verified-label").first()).toContainText(
        "Imported review (Etsy)"
      )
    } finally {
      if (createdReviewId) {
        const delRes = await fetch(`${BACKEND_URL}/admin/reviews/${createdReviewId}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        })
        expect(delRes.status).toBe(200)
      }
    }

    // Confirm garden-mug card no longer shows stars after deletion (demo reviews on other mugs stay intact)
    await page.goto("/shop/mug", { waitUntil: "networkidle" })
    const clearedCard = page
      .getByTestId("product-card")
      .filter({ has: page.locator('a[href^="/garden-mug-p"]') })
      .first()
    await expect(clearedCard).toBeVisible()
    await expect(clearedCard.getByTestId("product-rating")).toHaveCount(0)
  })
})
