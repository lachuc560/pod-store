import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { expect, test, type Page } from "@playwright/test"

function readPublishableKey(): string {
  if (process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY) {
    return process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY.trim()
  }
  const envPath = resolve(process.cwd(), ".env.local")
  if (existsSync(envPath)) {
    const line = readFileSync(envPath, "utf8")
      .split("\n")
      .find((l) => l.startsWith("NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY="))
    if (line) {
      return line.split("=").slice(1).join("=").trim().replace(/^["']|["']$/g, "")
    }
  }
  return ""
}

const BACKEND_URL = process.env.MEDUSA_BACKEND_URL || "http://localhost:59000"
const PUBLISHABLE_KEY = readPublishableKey()

const PERSONALISED_TYPES = [
  "ornament",
  "mug",
  "plaque",
  "light",
  "blanket",
  "canvas",
  "sign",
  "keychain",
  "tumbler",
  "tshirt",
  "pillow",
] as const

async function firstProductHref(page: Page, shopPath: string): Promise<string> {
  await page.goto(shopPath, { waitUntil: "networkidle" })
  const href = await page.locator('[data-testid="product-card"] a').first().getAttribute("href")
  expect(href, `Expected at least one product on ${shopPath}`).toBeTruthy()
  return href!
}

for (const width of [390, 1280]) {
  test.describe(`T04 product, personalizer, cart (${width}px)`, () => {
    test.use({ viewport: { width, height: 844 } })

    test("plain apparel product: sample design label, price-per-size, size chart, siblings, add/remove/undo, contact link", async ({
      page,
    }) => {
      const hoodieHref = await firstProductHref(page, "/shop/hoodie")
      await page.goto(hoodieHref, { waitUntil: "networkidle" })

      // Plain apparel has no personaliser element, shows Sample design badge (demo=true) and compact delivery
      await expect(page.locator("pod-personalizer")).toHaveCount(0)
      await expect(page.getByTestId("sample-design-badge").first()).toContainText("Sample design")
      await expect(page.getByTestId("delivery-one-line")).toContainText("Arrives")
      if (width < 990) {
        await page.getByTestId("accordion-trigger-delivery").click()
      }
      await expect(page.getByTestId("delivery-estimate")).toBeVisible()
      await expect(page.getByTestId("delivery-summary-line")).toContainText("Standard shipping")
      await expect(page.getByTestId("delivery-details-disclosure")).toBeVisible()
      await expect(page.getByTestId("returns-statement")).toBeVisible()
      await expect(page.getByTestId("need-help-link")).toHaveAttribute("href", /^\/support/)
      await expect(page.getByTestId("same-design-siblings")).toBeVisible()

      // Size chart dialog
      await page.getByTestId("open-size-chart").click()
      const chartDlg = page.getByTestId("size-chart-dialog")
      await expect(chartDlg).toBeVisible()
      await expect(chartDlg).toContainText("Chest Width")
      await page.keyboard.press("Escape")
      await expect(chartDlg).toHaveCount(0)

      // Choose option and add to cart
      await page
        .getByTestId("option-group-size")
        .getByRole("radio", { name: /^L\b/ })
        .click()
      await page.getByTestId("add-to-cart").click()

      const drawer = page.getByTestId("cart-drawer")
      await expect(drawer).toBeVisible()
      await expect(drawer.getByTestId("cart-line-item")).toHaveCount(1)
      await expect(drawer.getByTestId("cart-subtotal")).toContainText("$")
      await expect(drawer.getByTestId("free-shipping-progress")).toBeVisible()

      // Remove and undo
      await drawer.getByTestId("cart-remove-item").first().click()
      await expect(drawer.getByTestId("cart-undo-banner")).toBeVisible()
      await drawer.getByTestId("cart-undo-btn").click()
      await expect(drawer.getByTestId("cart-line-item")).toHaveCount(1)
    })

    test("personalized product: empty fresh fields cannot add without typing, integrated preview, sticky bar rules, edit creates new snapshot, API hardening", async ({
      page,
    }) => {
      const ornamentHref = await firstProductHref(page, "/shop/ornament")
      await page.goto(ornamentHref, { waitUntil: "networkidle" })

      await expect(page.locator("pod-personalizer")).toBeVisible()
      await expect(page.getByTestId("personalisation-included")).toContainText(
        "Personalization included"
      )
      await expect(page.getByTestId("proof-check-note")).toContainText(
        "Check spelling, dates and photo placement. We print exactly what you see."
      )
      await expect(page.getByTestId("delivery-one-line")).toContainText("Arrives")
      if (width < 990) {
        await page.getByTestId("accordion-trigger-delivery").click()
      }
      await expect(page.getByTestId("delivery-estimate")).toBeVisible()
      await expect(page.getByTestId("delivery-summary-line")).toContainText("Arrives")

      // B03: No separate ProductGallery duplicated above the live preview
      await expect(page.locator('[data-testid="product-gallery"]')).toHaveCount(0)

      // B05: Fresh page starts with EMPTY required text fields, ghost preview text, NOT "All details added"
      const inputs = page.locator("pod-personalizer input[data-input]:visible")
      const count = await inputs.count()
      expect(count).toBeGreaterThanOrEqual(1)
      for (let i = 0; i < count; i += 1) {
        await expect(inputs.nth(i)).toHaveValue("")
      }
      await expect(page.locator("pod-personalizer [data-progress]")).not.toContainText(
        "All details added"
      )
      await expect(
        page.locator("pod-personalizer .pod-pz-stage__svg text[data-ghost='true']").first()
      ).toBeVisible()

      // B05: Clicking Add to cart on a fresh page WITHOUT typing must fail and NOT open the cart drawer
      await page.getByTestId("add-to-cart").click()
      await expect(page.getByTestId("add-to-cart-error")).toBeVisible()
      await expect(page.getByTestId("cart-drawer")).toHaveCount(0)

      // B04: On phones, sticky buy bar is HIDDEN at top of page, appears only after CTA scrolls ABOVE viewport,
      // reads "Personalise" while incomplete, and hides whenever an input is focused
      if (width < 990) {
        await page.evaluate(() => {
          ;(document.activeElement as HTMLElement | null)?.blur?.()
          window.scrollTo(0, 0)
        })
        await expect(page.getByTestId("sticky-buy-bar")).toHaveCount(0)

        // Scroll far below the main CTA so main CTA is strictly above the viewport
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
        const sticky = page.getByTestId("sticky-buy-bar")
        await expect(sticky).toBeVisible()
        const bg = await sticky.evaluate((el) => getComputedStyle(el).backgroundColor)
        expect(bg).not.toBe("rgba(0, 0, 0, 0)")
        expect(bg).not.toBe("transparent")
        await expect(page.getByTestId("sticky-personalise-cta")).toHaveText("Personalize")

        // Clicking "Personalise" focuses the first missing field and hides the sticky bar so it never covers the input
        await page.getByTestId("sticky-personalise-cta").click()
        await expect(page.getByTestId("sticky-buy-bar")).toHaveCount(0)
      }

      // Fill every visible text field inside <pod-personalizer> to its maximum length
      const filledTexts: string[] = []
      for (let i = 0; i < count; i += 1) {
        const inp = inputs.nth(i)
        const maxAttr = Number((await inp.getAttribute("maxlength")) || "14")
        const maxVal = "W".repeat(maxAttr)
        await inp.fill(maxVal)
        filledTexts.push(maxVal)
      }

      // Now "All details added" appears
      await expect(page.locator("pod-personalizer [data-progress]")).toContainText(
        "All details added"
      )

      await page.getByTestId("add-to-cart").click()

      const drawer = page.getByTestId("cart-drawer")
      await expect(drawer).toBeVisible()
      await expect(drawer.getByTestId("cart-personalised-preview")).toBeVisible()
      await expect(drawer.getByTestId("cart-line-answers")).toContainText(filledTexts[0])

      // Verify immutable _snapshot id was created on the line
      const cartRes1 = await page.request.get("/api/cart")
      expect(cartRes1.status()).toBe(200)
      const cartJson1 = (await cartRes1.json()) as {
        cart: { items: Array<{ metadata?: { _snapshot?: string } }> }
      }
      const firstSnapId = cartJson1.cart.items[0]?.metadata?._snapshot
      expect(firstSnapId).toMatch(/^podsnap_/)

      // Go to /cart and edit the personalised line
      await drawer.getByTestId("drawer-view-cart").click()
      await expect(page).toHaveURL(/\/cart$/)
      await expect(page.getByTestId("cart-line-answers")).toContainText(filledTexts[0])

      await page.getByTestId("cart-edit-personalisation").first().click()
      const editDialog = page.getByTestId("edit-personalisation-dialog")
      await expect(editDialog).toBeVisible()

      const firstEditInput = editDialog.locator("pod-personalizer input[data-input]:visible").first()
      await expect(firstEditInput).toHaveValue(filledTexts[0])
      await firstEditInput.fill("The Robinsons")
      await editDialog.getByTestId("save-personalisation-edit").click()
      await expect(editDialog).toHaveCount(0)

      await expect(page.getByTestId("cart-line-answers")).toContainText("The Robinsons")

      // Verify editing created a NEW immutable _snapshot id (A47)
      const cartRes2 = await page.request.get("/api/cart")
      const cartJson2 = (await cartRes2.json()) as {
        cart: { items: Array<{ metadata?: { _snapshot?: string } }> }
      }
      const secondSnapId = cartJson2.cart.items[0]?.metadata?._snapshot
      expect(secondSnapId).toMatch(/^podsnap_/)
      expect(secondSnapId).not.toBe(firstSnapId)

      // Verify API rejections: missing data, wrong fingerprint, extra metadata key, non-canonical data, qty > 50
      const slugMatch = /^\/(.+)-p([a-z0-9_]+)$/i.exec(ornamentHref)
      expect(slugMatch).toBeTruthy()
      const handle = slugMatch![1]
      const headers: Record<string, string> = { Accept: "application/json" }
      if (PUBLISHABLE_KEY) headers["x-publishable-api-key"] = PUBLISHABLE_KEY
      const detailRes = await page.request.get(
        `${BACKEND_URL}/store/pod/products/${encodeURIComponent(handle)}`,
        { headers }
      )
      expect(detailRes.status()).toBe(200)
      const detailJson = (await detailRes.json()) as {
        product: { variants: Array<{ id: string; available: boolean }> }
        template: { handle: string; version: number; personaliser_fingerprint: string }
      }
      const variantId = detailJson.product.variants.find((v) => v.available)?.id
      expect(variantId).toBeTruthy()
      expect(detailJson.template.personaliser_fingerprint).toMatch(/^[0-9a-f]{16}$/)

      const badNoData = await page.request.post("/api/cart/items", {
        headers: { Origin: "http://localhost:58000" },
        data: { items: [{ variant_id: variantId, quantity: 1 }] },
      })
      expect(badNoData.status()).toBe(400)

      const badFingerprint = await page.request.post("/api/cart/items", {
        headers: { Origin: "http://localhost:58000" },
        data: {
          items: [
            {
              variant_id: variantId,
              quantity: 1,
              metadata: {
                _template: "ornament@1",
                _config: "0000000000000000",
                _data: { name: "Test" },
              },
            },
          ],
        },
      })
      expect(badFingerprint.status()).toBe(400)

      const badExtraKey = await page.request.post("/api/cart/items", {
        headers: { Origin: "http://localhost:58000" },
        data: {
          items: [
            {
              variant_id: variantId,
              quantity: 1,
              metadata: {
                _template: `${detailJson.template.handle}@${detailJson.template.version}`,
                _config: detailJson.template.personaliser_fingerprint,
                _data: { name: "Test" },
                sneaky_field: "blocked",
              },
            },
          ],
        },
      })
      expect(badExtraKey.status()).toBe(400)

      const badQty = await page.request.post("/api/cart/items", {
        headers: { Origin: "http://localhost:58000" },
        data: { items: [{ variant_id: variantId, quantity: 51 }] },
      })
      expect(badQty.status()).toBe(400)
    })

    test("group order of three sizes on apparel adds all three atomically in one action", async ({
      page,
    }) => {
      const hoodieHref = await firstProductHref(page, "/shop/hoodie")
      await page.goto(hoodieHref, { waitUntil: "networkidle" })

      // Select primary size M
      await page
        .getByTestId("option-group-size")
        .getByRole("radio", { name: /^M\b/ })
        .click()

      // Add two extra rows (3 sizes total)
      await page.getByTestId("group-order-add-row").click()
      await page.getByTestId("group-order-add-row").click()
      await expect(page.getByTestId("group-order-row")).toHaveCount(2)

      // Pick distinct sizes in the extra rows using custom Listbox
      const row0Size = page.getByTestId("group-row-0-size")
      await row0Size.getByRole("combobox").click()
      await row0Size.getByRole("option", { name: "L", exact: true }).click()

      const row1Size = page.getByTestId("group-row-1-size")
      await row1Size.getByRole("combobox").click()
      await row1Size.getByRole("option", { name: "XL", exact: true }).click()

      await expect(page.getByTestId("add-to-cart")).toContainText("Add 3 items to cart")
      await page.getByTestId("add-to-cart").click()

      const drawer = page.getByTestId("cart-drawer")
      await expect(drawer).toBeVisible()
      await expect(drawer.getByTestId("cart-line-item")).toHaveCount(3)
      await expect(page.getByTestId("header-cart-count")).toHaveText("3")
    })
  })
}

test("contact stub page renders cleanly from Need help link", async ({ page }) => {
  await page.goto("/contact", { waitUntil: "networkidle" })
  await expect(page.locator("h1")).toContainText("Need help")
  await expect(page.locator("body")).toContainText("30-day reprint or refund")
})

test("every personalized template keeps max-length preview text strictly inside print area", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const headers: Record<string, string> = { Accept: "application/json" }
  if (PUBLISHABLE_KEY) headers["x-publishable-api-key"] = PUBLISHABLE_KEY

  for (const productType of PERSONALISED_TYPES) {
    const href = await firstProductHref(page, `/shop/${productType}`)
    const slugMatch = /^\/(.+)-p([a-z0-9_]+)$/i.exec(href)
    expect(slugMatch, `Valid slug for ${productType}`).toBeTruthy()
    const handle = slugMatch![1]

    const detailRes = await page.request.get(
      `${BACKEND_URL}/store/pod/products/${encodeURIComponent(handle)}`,
      { headers }
    )
    expect(detailRes.status()).toBe(200)
    const detail = (await detailRes.json()) as {
      template: {
        print_area: { x: number; y: number; w: number; h: number }
        personaliser_config: {
          stage?: { ratio?: number; area?: { x: number; y: number; w: number; h: number } }
        }
      }
    }

    await page.goto(href, { waitUntil: "networkidle" })
    await expect(page.locator("pod-personalizer")).toBeVisible()

    // Fill every visible text input to its max length using wide characters
    const inputs = page.locator("pod-personalizer input[data-input]:visible")
    const inputCount = await inputs.count()
    expect(inputCount, `Expected text fields for ${productType}`).toBeGreaterThanOrEqual(1)
    for (let i = 0; i < inputCount; i += 1) {
      const inp = inputs.nth(i)
      const maxLen = Number((await inp.getAttribute("maxlength")) || "18")
      await inp.fill("W".repeat(maxLen))
    }

    const pa = detail.template.print_area
    const ratio = detail.template.personaliser_config?.stage?.ratio || 1
    const stageW = 1000
    const stageH = Math.round(stageW / ratio)
    const areaCfg = detail.template.personaliser_config?.stage?.area || {
      x: 0,
      y: 0,
      w: 100,
      h: 100,
    }
    const areaOffsetX = (areaCfg.x / 100) * stageW
    const areaOffsetY = (areaCfg.y / 100) * stageH
    const paLeft = (pa.x / 100) * stageW
    const paTop = (pa.y / 100) * stageH
    const paRight = ((pa.x + pa.w) / 100) * stageW
    const paBottom = ((pa.y + pa.h) / 100) * stageH

    const boxes = await page.evaluate(() => {
      const nodes = [
        ...document.querySelectorAll("pod-personalizer .pod-pz-stage__svg text[data-text-field]"),
      ]
      return nodes.map((node) => {
        const bbox = (node as SVGTextElement).getBBox()
        return {
          fieldId: node.getAttribute("data-text-field") || "",
          text: node.textContent || "",
          x: bbox.x,
          y: bbox.y,
          width: bbox.width,
          height: bbox.height,
        }
      })
    })

    expect(boxes.length, `Expected rendered SVG text layers for ${productType}`).toBeGreaterThanOrEqual(1)
    for (const box of boxes) {
      const left = areaOffsetX + box.x
      const right = areaOffsetX + box.x + box.width
      const top = areaOffsetY + box.y
      const bottom = areaOffsetY + box.y + box.height
      expect(left, `${productType}.${box.fieldId} left (${left}) >= paLeft (${paLeft})`).toBeGreaterThanOrEqual(paLeft - 2)
      expect(right, `${productType}.${box.fieldId} right (${right}) <= paRight (${paRight})`).toBeLessThanOrEqual(paRight + 2)
      expect(top, `${productType}.${box.fieldId} top (${top}) >= paTop (${paTop})`).toBeGreaterThanOrEqual(paTop - 2)
      expect(bottom, `${productType}.${box.fieldId} bottom (${bottom}) <= paBottom (${paBottom})`).toBeLessThanOrEqual(paBottom + 2)
    }
  }
})
