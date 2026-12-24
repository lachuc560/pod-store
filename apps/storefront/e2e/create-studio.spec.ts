import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Page } from "@playwright/test"
import sharp from "sharp"

const photo = () =>
  sharp({ create: { width: 1600, height: 1600, channels: 3, background: "#7ab4dc" } }).jpeg().toBuffer()

async function noSideScroll(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth
    )
  ).toBe(false)
}

async function noSevereAxe(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze()
  expect(violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([])
}

test.describe("/create studio", () => {
  for (const width of [390, 1280]) {
    test(`${width}px: own photo and words go from /create to the cart`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await page.goto("/create")
      await expect(page.getByTestId("create-photo-grid").getByRole("link")).not.toHaveCount(0)
      await noSideScroll(page)
      await noSevereAxe(page)

      await page.getByTestId("create-photo-grid").getByRole("link", { name: /Your Photo Mug/ }).click()
      await expect(page).toHaveURL(/\/create\?type=mug&design=/)
      await expect(page.locator("h1")).toHaveCount(1)
      await expect(page.getByTestId("studio-designs").locator('[aria-current="true"]')).toContainText(
        "Your Photo Mug"
      )

      const editor = page.getByTestId("personaliser-section")
      await editor.locator('input[type="file"]').setInputFiles({
        name: "photo.jpg",
        mimeType: "image/jpeg",
        buffer: await photo(),
      })
      await expect(editor.locator("[data-progress]")).toContainText("All details added")
      await editor.getByLabel("First line").fill("The Parkers")
      await editor.getByRole("radio", { name: "Heart" }).click()
      await expect(editor.locator("svg image").nth(1)).toHaveCount(1)
      await expect(editor.locator("svg text").first()).toContainText("The Parkers")
      await noSideScroll(page)
      await noSevereAxe(page)

      const added = page.waitForResponse(
        (r) => r.url().includes("/api/cart") && r.request().method() === "POST"
      )
      await page.getByTestId("add-to-cart").click()
      expect((await added).ok()).toBe(true)
      await expect(page.getByTestId("cart-drawer")).toContainText("Your Photo Mug")
    })
  }

  test("changing product and design keeps the shopper on one page", async ({ page }) => {
    await page.goto("/create?type=mug")
    await page.getByTestId("studio-types").getByRole("link", { name: "Blankets", exact: false }).click()
    await expect(page).toHaveURL(/\/create\?type=blanket/)
    await page.getByTestId("studio-design").nth(1).click()
    await expect(page).toHaveURL(/design=/)
    await expect(page.getByTestId("personaliser-section")).toBeVisible()

    await page.goto("/create?type=no-such-type")
    await expect(page.getByTestId("create-types-grid")).toBeVisible()
  })
})
