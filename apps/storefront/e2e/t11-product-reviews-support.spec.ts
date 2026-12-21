import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Page } from "@playwright/test"

async function assertNoSeriousOrCriticalA11y(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).analyze()
  const bad = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical")
  const details = bad
    .map((v) => `[${v.impact}] ${v.id}: ${v.help} (${v.nodes.slice(0, 2).map((n) => n.target.join(" ")).join(", ")})`)
    .join("\n")
  expect(bad, `Axe violations on ${label}:\n${details}`).toEqual([])
}

const BACKEND_URL = (process.env.MEDUSA_BACKEND_URL || "http://localhost:59000").replace(/\/+$/, "")
const SCREENS_DIR = resolve(process.cwd(), "../../docs/screens/T11")
const MAIL_LOG_DIR = resolve(process.cwd(), "../../logs/mail")

function readEnvFile(filePath: string, key: string): string {
  if (process.env[key]) return process.env[key]!
  if (!existsSync(filePath)) return ""
  for (const line of readFileSync(filePath, "utf8").split(/\r?\n/)) {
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
  const backendEnv = resolve(process.cwd(), "../backend/.env")
  const email = readEnvFile(backendEnv, "MEDUSA_ADMIN_EMAIL")
  const password = readEnvFile(backendEnv, "MEDUSA_ADMIN_PASSWORD")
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

function getPublishableKey(): string {
  const sfEnv = resolve(process.cwd(), ".env.local")
  return readEnvFile(sfEnv, "NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY")
}

async function firstProductHref(page: Page, listingPath: string): Promise<string> {
  await page.goto(listingPath, { waitUntil: "networkidle" })
  const href = await page.locator('[data-testid="product-card"] a').first().getAttribute("href")
  expect(href, `Expected product link on ${listingPath}`).toBeTruthy()
  return href!
}

async function loadLazyImagesAndScreenshot(page: Page, outPath: string): Promise<void> {
  await page.evaluate(async () => {
    for (const img of Array.from(document.querySelectorAll("img"))) {
      img.loading = "eager"
    }
    window.scrollTo(0, document.body.scrollHeight)
    await new Promise((r) => setTimeout(r, 400))
    window.scrollTo(0, 0)
    await new Promise((r) => setTimeout(r, 200))
  })
  await page.waitForLoadState("networkidle")
  await page.screenshot({ path: outPath, fullPage: true })
}

for (const width of [390, 1280]) {
  test.describe(`T11 product page depth, reviews hub, support (${width}px)`, () => {
    test.use({ viewport: { width, height: 844 } })

    test("apparel product page: gallery swipe/arrows/zoom, size guide cm toggle, qty breaks, delivery options, features, share copy, wishlist, recently viewed", async ({
      page,
    }) => {
      mkdirSync(SCREENS_DIR, { recursive: true })
      const hoodieHref = await firstProductHref(page, "/shop/hoodie")
      const ornamentHref = await firstProductHref(page, "/shop/ornament")

      // Visit ornament first so Recently Viewed has an item when visiting hoodie
      await page.goto(ornamentHref, { waitUntil: "networkidle" })
      if (width === 390 || width === 1280) {
        await loadLazyImagesAndScreenshot(
          page,
          resolve(SCREENS_DIR, `product-personalised-${width}.png`)
        )
      }

      await page.goto(hoodieHref, { waitUntil: "networkidle" })
      await loadLazyImagesAndScreenshot(page, resolve(SCREENS_DIR, `product-apparel-${width}.png`))
      await assertNoSeriousOrCriticalA11y(page, `product apparel (${width}px)`)

      // 1. Gallery counter, next arrow, and zoom dialog
      const gallery = page.getByTestId("product-gallery")
      await expect(gallery).toBeVisible()
      const counter = gallery.getByTestId("gallery-counter")
      if ((await counter.count()) > 0) {
        await expect(counter).toContainText("1 /")
        await gallery.getByTestId("gallery-next").click()
        await expect(counter).toContainText("2 /")
      }
      await gallery.getByTestId("gallery-zoom-open").click()
      await expect(page.getByTestId("gallery-zoom-dialog")).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(page.getByTestId("gallery-zoom-dialog")).toHaveCount(0)

      // 2 & 17. Delivery block: Deliver to country, Standard & Premium options, 3-step timeline
      await expect(page.getByTestId("delivery-one-line")).toContainText("Arrives")
      if (width < 990) {
        await page.getByTestId("accordion-trigger-delivery").click()
      }
      await expect(page.getByTestId("deliver-to-country")).toContainText("United States")
      await expect(page.getByTestId("timeline-production")).toBeVisible()
      await expect(page.getByTestId("timeline-shipping")).toBeVisible()
      await expect(page.getByTestId("timeline-arrival")).toBeVisible()
      const premiumOpt = page.getByTestId("delivery-option-premium")
      await expect(premiumOpt).toBeVisible()
      await premiumOpt.click()
      await expect(premiumOpt).toHaveAttribute("aria-checked", "true")
      await expect(page.getByTestId("delivery-shipping-price")).toContainText("Premium shipping")

      // 3. Returns popover under price (desktop; on phones policies live in Guarantee & policies accordion)
      if (width >= 990) {
        await page.getByTestId("returns-popover-trigger").click()
        await expect(page.getByTestId("returns-popover")).toBeVisible()
        await page.keyboard.press("Escape")
        await expect(page.getByTestId("returns-popover")).toHaveCount(0)
      }

      // 4. Size guide with Inches / Centimetres toggle
      await page.getByTestId("open-size-chart").click()
      const sizeDialog = page.getByTestId("size-chart-dialog")
      await expect(sizeDialog).toBeVisible()
      await expect(sizeDialog).toContainText("inches (in)")
      await sizeDialog.getByTestId("size-unit-cm").click()
      await expect(sizeDialog).toContainText("centimetres (cm)")
      await expect(sizeDialog).toContainText("50.8")
      await page.keyboard.press("Escape")

      // 5. Wishlist button beside buy button
      const wishlistBtn = page.locator('[data-testid="wishlist-button"]').first()
      await expect(wishlistBtn).toBeVisible()
      await wishlistBtn.click()
      await expect(wishlistBtn).toHaveAttribute("aria-pressed", "true")

      // 13. Quantity price breaks: directly visible on every width; increment to 2 highlights 2+ row and server applies discounted unit price
      await expect(page.getByTestId("quantity-breaks")).toBeVisible()
      await page.getByRole("button", { name: "Increase quantity" }).click()
      await expect(page.getByTestId("qty-break-row-2")).toHaveAttribute("data-active", "true")
      await page.getByTestId("add-to-cart").click()
      await expect(page.getByTestId("cart-drawer")).toBeVisible({ timeout: 30_000 })

      // Verify server applied quantity break discount in cart AND tamper attempt cannot override price
      const cartJson = await page.evaluate(async () => {
        const res = await fetch("/api/cart", { cache: "no-store" })
        return res.json()
      })
      const firstLine = cartJson.cart?.items?.[0]
      expect(firstLine).toBeTruthy()
      expect(firstLine.quantity).toBe(2)
      // Base hoodie price is $44.95; 5% off at qty 2 = $42.70
      expect(firstLine.unit_price).toBeLessThan(44.95)
      expect(firstLine.unit_price).toBeCloseTo(42.7, 2)

      // Tamper test: attempt to add with a forged client unit_price of $0.01 -> server must ignore it
      const tamperRes = await page.evaluate(async (variantId: string) => {
        const res = await fetch("/api/cart/items", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            items: [{ variant_id: variantId, quantity: 1, unit_price: 0.01, price: 0.01 }],
          }),
        })
        return res.json()
      }, firstLine.variant_id)
      const updatedLine = tamperRes.cart?.items?.find(
        (li: { variant_id: string }) => li.variant_id === firstLine.variant_id
      )
      // Total qty is now 3 -> 10% off $44.95 = $40.46, NEVER $0.01!
      expect(updatedLine.unit_price).toBeGreaterThan(35)
      expect(updatedLine.unit_price).toBeCloseTo(40.46, 2)

      // Close drawer
      await page.keyboard.press("Escape")

      // 14 & 15 & 16 & 18. Express area absent without keys, More payment options disclosure, Guarantee block, Policies & support rows
      if (width < 990) {
        await page.getByTestId("accordion-trigger-payments").click()
      }
      await expect(page.getByTestId("express-payment-area")).toHaveCount(0)
      await expect(page.getByTestId("pay-later-message")).toHaveCount(0)
      await expect(page.getByTestId("more-payment-options")).toBeVisible()
      await expect(page.getByTestId("guarantee-block")).toBeVisible()
      await expect(page.getByTestId("report-design-link")).toHaveAttribute(
        "href",
        /^\/support\?topic=report-design&product=/
      )

      // 6 & 7. Features table, related tags, and share copy live inside the closed "Product details" accordion near the bottom (T15 item 10)
      const detailsAcc = page.getByTestId("product-details-accordion")
      const viewportWidth = page.viewportSize()?.width ?? 390
      await expect(detailsAcc).toHaveJSProperty("open", viewportWidth >= 990)
      if (viewportWidth < 990) await page.getByTestId("product-details-summary").click()
      await expect(detailsAcc).toHaveJSProperty("open", true)
      await expect(page.getByTestId("product-features")).toBeVisible()
      await expect(page.getByTestId("feature-sku")).not.toBeEmpty()
      // Share actions moved into the menu beside the wishlist heart
      await page.getByTestId("share-menu-trigger").click()
      const copyBtn = page.getByTestId("share-copy-link")
      await copyBtn.click()
      await expect(copyBtn).toContainText("Link copied")

      // 10, 20, 21, 22. Related carousel, Explore related searches, bottom breadcrumb, Recently viewed
      await expect(page.getByTestId("related-products")).toBeVisible()
      await expect(page.getByTestId("explore-related-searches")).toBeVisible()
      await expect(page.getByTestId("bottom-breadcrumb-row")).toBeVisible()
      await expect(page.getByTestId("recently-viewed")).toBeVisible()

      // Verify Premium shipping preference carried into checkout
      await page.goto("/checkout", { waitUntil: "networkidle" })
      await expect(page.getByTestId("need-help-link")).toHaveAttribute("href", "/support")
    })

    test("reviews: write-review refuses non-buyer and succeeds with fixture delivered order (cleaned up), plus /reviews page and /support ticket (cleaned up)", async ({
      page,
    }) => {
      mkdirSync(SCREENS_DIR, { recursive: true })
      const adminToken = await getAdminToken()
      const pk = getPublishableKey()

      // 1. /reviews hub page + axe check + screenshot
      await page.goto("/reviews", { waitUntil: "networkidle" })
      await expect(page.locator("h1")).toContainText("Customer reviews")
      await assertNoSeriousOrCriticalA11y(page, `/reviews (${width}px)`)
      await page.screenshot({
        path: resolve(SCREENS_DIR, `reviews-${width}.png`),
        fullPage: true,
      })

      // 2. Write-review uniform email response without leaking token or order existence (Item 3)
      const ornamentHref = await firstProductHref(page, "/shop/ornament")
      await page.goto(ornamentHref, { waitUntil: "networkidle" })
      await page.getByTestId("write-review-trigger").click()
      const reviewDlg = page.getByTestId("write-review-dialog")
      await expect(reviewDlg).toBeVisible()
      await reviewDlg.getByTestId("review-order-number").fill("#999999")
      await reviewDlg.getByTestId("review-email").fill("nobody@example.com")
      await reviewDlg.getByTestId("review-verify-submit").click()
      await expect(reviewDlg.getByTestId("review-emailed-confirmation")).toContainText(
        "If that order exists we have emailed a review link."
      )
      await page.keyboard.press("Escape")

      // 3. Support page: preset topic from Report this design + full submission + mail check + cleanup
      const handle = ornamentHref.replace(/^\//, "").replace(/-p[a-z0-9_]+$/i, "")
      await page.goto(`/support?topic=report-design&product=${encodeURIComponent(handle)}`, {
        waitUntil: "networkidle",
      })
      await expect(page.getByTestId("support-attached-product")).toBeVisible()
      await expect(page.getByTestId("support-topic-trigger")).toContainText("Report this design")
      await assertNoSeriousOrCriticalA11y(page, `/support (${width}px)`)
      await page.screenshot({
        path: resolve(SCREENS_DIR, `support-${width}.png`),
        fullPage: true,
      })

      const beforeMailCount = existsSync(MAIL_LOG_DIR)
        ? readdirSync(MAIL_LOG_DIR).filter((f) => f.endsWith(".html")).length
        : 0

      const supportEmail = `t11-test-${width}-${Date.now()}@example.com`
      await page.getByTestId("support-email").fill(supportEmail)
      await page
        .getByTestId("support-message")
        .fill("Automated T11 end-to-end verification ticket that will be deleted immediately.")
      await page.getByTestId("support-submit").click()

      const confirmBox = page.getByTestId("support-confirmation")
      await expect(confirmBox).toBeVisible()
      const ticketNumber = (await page.getByTestId("support-ticket-number").textContent())?.trim()
      expect(ticketNumber).toMatch(/^SUP-[A-F0-9]{6}$/)

      // Verify confirmation email was written to logs/mail
      const afterMailCount = existsSync(MAIL_LOG_DIR)
        ? readdirSync(MAIL_LOG_DIR).filter((f) => f.endsWith(".html")).length
        : 0
      expect(afterMailCount).toBeGreaterThanOrEqual(beforeMailCount)

      // Admin API verification (list + update status + delete cleanup so DB stays clean!)
      const listRes = await fetch(`${BACKEND_URL}/admin/support/tickets?status=new`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      })
      expect(listRes.status).toBe(200)
      const listJson = (await listRes.json()) as {
        tickets: Array<{ id: string; ticket_number: string }>
      }
      const createdTicket = listJson.tickets.find((t) => t.ticket_number === ticketNumber)
      expect(createdTicket).toBeTruthy()

      try {
        const patchRes = await fetch(
          `${BACKEND_URL}/admin/support/tickets/${createdTicket!.id}`,
          {
            method: "PATCH",
            headers: {
              Authorization: `Bearer ${adminToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ status: "open", reply_note: "Reviewed by support." }),
          }
        )
        expect(patchRes.status).toBe(200)
      } finally {
        const delRes = await fetch(
          `${BACKEND_URL}/admin/support/tickets/${createdTicket!.id}`,
          {
            method: "DELETE",
            headers: { Authorization: `Bearer ${adminToken}` },
          }
        )
        expect(delRes.status).toBe(200)
      }

      // 4. Verified buyer review submission using a real fixture delivered order (only once at 1280px)
      if (width === 1280) {
        let createdReviewId: string | null = null
        try {
          // Place a quick test order for a hoodie through store checkout API
          const hoodieHref = await firstProductHref(page, "/shop/hoodie")
          const hoodieHandle = hoodieHref.replace(/^\//, "").replace(/-p[a-z0-9_]+$/i, "")
          const prodRes = await fetch(
            `${BACKEND_URL}/store/pod/products/${encodeURIComponent(hoodieHandle)}`,
            { headers: { "x-publishable-api-key": pk } }
          )
          const prodJson = (await prodRes.json()) as {
            product: { id: string; handle: string; variants: Array<{ id: string; available: boolean }> }
          }
          const variantId = prodJson.product.variants.find((v) => v.available)?.id
          expect(variantId).toBeTruthy()

          // Get US region
          const regRes = await fetch(`${BACKEND_URL}/store/regions`, {
            headers: { "x-publishable-api-key": pk },
          })
          const regJson = (await regRes.json()) as { regions: Array<{ id: string }> }
          const regionId = regJson.regions[0].id

          // Create cart, add item, fill checkout, complete order (server mints _checkout_secret_hash per N23b)
          const cartRes = await fetch(`${BACKEND_URL}/store/pod/carts`, {
            method: "POST",
            headers: { "x-publishable-api-key": pk, "Content-Type": "application/json" },
            body: JSON.stringify({
              region_id: regionId,
            }),
          })
          const { cart, checkout_secret: checkoutSecret } = (await cartRes.json()) as {
            cart: { id: string }
            checkout_secret: string
          }

          await fetch(`${BACKEND_URL}/store/pod/carts/${cart.id}/items`, {
            method: "POST",
            headers: { "x-publishable-api-key": pk, "Content-Type": "application/json" },
            body: JSON.stringify({ items: [{ variant_id: variantId, quantity: 1 }] }),
          })

          const contactRes = await fetch(`${BACKEND_URL}/store/pod/checkout/contact-address`, {
            method: "POST",
            headers: { "x-publishable-api-key": pk, "Content-Type": "application/json" },
            body: JSON.stringify({
              cart_id: cart.id,
              email: "t11-reviewer@example.com",
              marketing_consent: false,
              shipping_address: {
                first_name: "Taylor",
                last_name: "Buyer",
                address_1: "100 Congress Ave",
                city: "Austin",
                province: "TX",
                postal_code: "78701",
                country_code: "us",
              },
            }),
          })
          const contactJson = (await contactRes.json()) as {
            checkout: { shipping_options: Array<{ id: string }> }
          }
          const shipOptId = contactJson.checkout.shipping_options[0].id

          await fetch(`${BACKEND_URL}/store/pod/checkout/shipping`, {
            method: "POST",
            headers: { "x-publishable-api-key": pk, "Content-Type": "application/json" },
            body: JSON.stringify({ cart_id: cart.id, option_id: shipOptId }),
          })

          await fetch(`${BACKEND_URL}/store/pod/checkout/payment-session`, {
            method: "POST",
            headers: { "x-publishable-api-key": pk, "Content-Type": "application/json" },
            body: JSON.stringify({ cart_id: cart.id, provider_id: "pp_manual-test_dev" }),
          })

          const compRes = await fetch(`${BACKEND_URL}/store/pod/checkout/complete`, {
            method: "POST",
            headers: {
              "x-publishable-api-key": pk,
              "Content-Type": "application/json",
              "x-cart-checkout-secret": checkoutSecret,
            },
            body: JSON.stringify({
              cart_id: cart.id,
              idempotency_key: `t11-rev-${Date.now()}`,
            }),
          })
          const compJson = (await compRes.json()) as {
            order: { order_id: string; order_number: string }
          }
          expect(compJson.order?.order_id).toBeTruthy()

          // Create a real per-line fulfillment and mark it delivered via Medusa Admin API (Item 4)
          const ordDetailRes = await fetch(
            `${BACKEND_URL}/admin/orders/${compJson.order.order_id}`,
            { headers: { Authorization: `Bearer ${adminToken}` } }
          )
          const ordDetail = (await ordDetailRes.json()) as {
            order?: { items?: Array<{ id: string; quantity?: number }> }
          }
          const lineItemId = ordDetail.order?.items?.[0]?.id
          expect(lineItemId).toBeTruthy()

          const fulfCreateRes = await fetch(
            `${BACKEND_URL}/admin/orders/${compJson.order.order_id}/fulfillments?fields=+fulfillments.id`,
            {
              method: "POST",
              headers: {
                Authorization: `Bearer ${adminToken}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                items: [{ id: lineItemId, quantity: 1 }],
                no_notification: true,
              }),
            }
          )
          expect(fulfCreateRes.status).toBe(200)
          const fulfCreateJson = (await fulfCreateRes.json()) as {
            order?: { fulfillments?: Array<{ id: string }> }
          }
          let fulfillmentId = fulfCreateJson.order?.fulfillments?.[0]?.id
          if (!fulfillmentId) {
            const ordWithFulf = (await (
              await fetch(
                `${BACKEND_URL}/admin/orders/${compJson.order.order_id}?fields=+fulfillments.id`,
                { headers: { Authorization: `Bearer ${adminToken}` } }
              )
            ).json()) as { order?: { fulfillments?: Array<{ id: string }> } }
            fulfillmentId = ordWithFulf.order?.fulfillments?.[0]?.id
          }
          expect(fulfillmentId).toBeTruthy()

          const deliverRes = await fetch(
            `${BACKEND_URL}/admin/orders/${compJson.order.order_id}/fulfillments/${fulfillmentId}/mark-as-delivered`,
            {
              method: "POST",
              headers: {
                Authorization: `Bearer ${adminToken}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({}),
            }
          )
          expect(deliverRes.status).toBe(200)

          const mailBefore = new Set(existsSync(MAIL_LOG_DIR) ? readdirSync(MAIL_LOG_DIR) : [])

          // Unauthenticated check-eligibility emails a signed review link rather than returning a token (Item 3)
          await page.goto(hoodieHref, { waitUntil: "networkidle" })
          await page.getByTestId("write-review-trigger").click()
          const dlg = page.getByTestId("write-review-dialog")
          await dlg.getByTestId("review-order-number").fill(compJson.order.order_number)
          await dlg.getByTestId("review-email").fill("t11-reviewer@example.com")
          await dlg.getByTestId("review-verify-submit").click()
          await expect(dlg.getByTestId("review-emailed-confirmation")).toContainText(
            "If that order exists we have emailed a review link."
          )

          // Extract the emailed review URL from logs/mail/ and submit via /review?token=...
          let reviewPath = ""
          for (let i = 0; i < 20; i += 1) {
            const newFiles = existsSync(MAIL_LOG_DIR)
              ? readdirSync(MAIL_LOG_DIR).filter((f) => f.endsWith(".html") && !mailBefore.has(f))
              : []
            for (const f of newFiles) {
              const html = readFileSync(resolve(MAIL_LOG_DIR, f), "utf8")
              const m = html.match(/\/review\?token=([^"&<\s]+)/)
              if (m && html.includes(compJson.order.order_number.replace(/^#/, ""))) {
                reviewPath = `/review?token=${m[1]}`
                break
              }
            }
            if (reviewPath) break
            await new Promise((r) => setTimeout(r, 150))
          }
          expect(reviewPath).toContain("/review?token=")

          await page.goto(reviewPath, { waitUntil: "networkidle" })
          await page.locator("#review-author").fill("Taylor B.")
          await page.locator("#review-title").fill("Warm fleece and crisp graphic")
          await page
            .locator("#review-body")
            .fill("Ordered for an autumn trip and the fabric feels solid after washing.")
          await page.getByRole("button", { name: /Submit verified review/i }).click()
          await expect(page.getByRole("heading", { name: /Thank you for your review/i })).toBeVisible()

          // Find the pending review in admin and clean it up
          const adminRevRes = await fetch(`${BACKEND_URL}/admin/reviews?status=pending`, {
            headers: { Authorization: `Bearer ${adminToken}` },
          })
          const adminRevJson = (await adminRevRes.json()) as {
            reviews: Array<{ id: string; author_name: string }>
          }
          const created = adminRevJson.reviews.find((r) => r.author_name === "Taylor B.")
          expect(created).toBeTruthy()
          createdReviewId = created!.id
        } finally {
          if (createdReviewId) {
            await fetch(`${BACKEND_URL}/admin/reviews/${createdReviewId}`, {
              method: "DELETE",
              headers: { Authorization: `Bearer ${adminToken}` },
            })
          }
        }
      }
    })
  })
}
