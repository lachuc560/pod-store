import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { expect, test, type Page } from "@playwright/test"

const REPO_ROOT = resolve(process.cwd(), "../..")
const MAIL_LOG_DIR = resolve(REPO_ROOT, "logs/mail")
const SCREENS_DIR = resolve(REPO_ROOT, "docs/screens/T05")
const BACKEND_URL = process.env.MEDUSA_BACKEND_URL || "http://localhost:59000"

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

const PUBLISHABLE_KEY = readPublishableKey()

async function firstProductHref(page: Page, shopPath: string): Promise<string> {
  await page.goto(shopPath, { waitUntil: "networkidle" })
  const href = await page.locator('[data-testid="product-card"] a').first().getAttribute("href")
  expect(href, `Expected at least one product on ${shopPath}`).toBeTruthy()
  return href!
}

async function addPersonalisedOrnamentToCart(page: Page, customText: string) {
  const ornamentHref = await firstProductHref(page, "/shop/ornament")
  await page.goto(ornamentHref, { waitUntil: "networkidle" })
  await expect(page.locator("pod-personalizer")).toBeVisible()

  const inputs = page.locator("pod-personalizer input[data-input]:visible")
  const count = await inputs.count()
  expect(count).toBeGreaterThanOrEqual(1)
  for (let i = 0; i < count; i += 1) {
    const inp = inputs.nth(i)
    const maxAttr = await inp.getAttribute("maxlength")
    const maxLen = maxAttr ? Number.parseInt(maxAttr, 10) : 16
    const val = i === 0 ? customText.slice(0, maxLen) : "2026".slice(0, maxLen)
    await inp.fill(val)
  }

  await page.getByTestId("add-to-cart").click()
  await expect(page.getByTestId("cart-drawer")).toBeVisible({ timeout: 30_000 })
}

async function addHoodieToCart(page: Page) {
  const hoodieHref = await firstProductHref(page, "/shop/hoodie")
  await page.goto(hoodieHref, { waitUntil: "networkidle" })
  await expect(page.locator("pod-personalizer")).toHaveCount(0)
  await page
    .getByTestId("option-group-size")
    .getByRole("radio", { name: /^L\b/ })
    .click()
  await page.getByTestId("add-to-cart").click()
  await expect(page.getByTestId("cart-drawer")).toBeVisible({ timeout: 30_000 })
}

for (const width of [390, 1280]) {
  test.describe(`T05 checkout, order email, and tracking (${width}px)`, () => {
    test.use({ viewport: { width, height: 844 } })

    test("empty checkout renders HTTP 200 with one h1 and link back to shop", async ({ page }) => {
      const res = await page.goto("/checkout", { waitUntil: "networkidle" })
      expect(res?.status()).toBe(200)
      await expect(page.locator("h1")).toHaveCount(1)
      await expect(page.getByTestId("checkout-empty")).toBeVisible()
      await expect(page.getByRole("link", { name: /back to shop/i })).toBeVisible()
    })

    test("full guest order with manual-test for personalized + apparel items, declined promo, address validation, confirmation email, and tracking lookup", async ({
      page,
    }) => {
      mkdirSync(SCREENS_DIR, { recursive: true })
      const mode = width < 990 ? "mobile" : "desktop"
      const shopperEmail = `guest-${width}-${Date.now()}@example.com`

      // 1. Add personalised ornament AND plain apparel hoodie
      await addPersonalisedOrnamentToCart(page, "The Rivera Home")
      await addHoodieToCart(page)

      // Go to checkout from drawer
      await page.getByTestId("drawer-checkout").click()
      await page.waitForURL("**/checkout")
      await expect(page.locator("h1")).toHaveCount(1)
      await expect(page.getByTestId("checkout-step-1")).toBeVisible()

      // Verify marketing consent is unchecked by default
      await expect(page.getByTestId("checkout-marketing")).not.toBeChecked()

      // 2. Open summary on mobile; verify both items + personalised preview & answers
      if (mode === "mobile") {
        await page.getByTestId("mobile-summary-toggle").click()
      }
      const summaryBody = page.getByTestId(`checkout-summary-body-${mode}`)
      await expect(summaryBody).toBeVisible()
      await expect(summaryBody.getByTestId("checkout-summary-item")).toHaveCount(2)
      await expect(summaryBody.getByTestId("checkout-item-preview").first()).toBeVisible()
      // Subtotal & total must reflect real non-zero server prices (never $0.00)
      await expect(page.getByTestId(`summary-subtotal-${mode}`)).not.toHaveText("$0.00")
      await expect(page.getByTestId(`summary-total-${mode}`)).not.toHaveText("$0.00")

      // 3. Test declined discount code -> clear inline error text
      await page.getByTestId(`promo-input-${mode}`).fill("BADCODE999")
      await page.getByTestId(`promo-apply-${mode}`).click()
      await expect(page.getByTestId(`promo-error-${mode}`)).toBeVisible()
      await expect(page.getByTestId(`promo-error-${mode}`)).toContainText("BADCODE999")

      if (mode === "mobile") {
        // Collapse mobile summary back before filling form
        await page.getByTestId("mobile-summary-toggle").click()
      }

      // 4. Test address validation errors on blur and on submit
      await page.getByTestId("checkout-email").fill("not-an-email")
      await page.getByTestId("checkout-email").blur()
      await expect(page.getByTestId("error-email")).toBeVisible()

      await page.getByTestId("checkout-postal").fill("ABCDE")
      await page.getByTestId("checkout-postal").blur()
      await expect(page.getByTestId("error-postal")).toBeVisible()

      await page.getByTestId("step1-continue").click()
      await expect(page.getByTestId("checkout-error-summary")).toBeVisible()
      await page.evaluate(() => window.scrollTo(0, 0))
      await page.screenshot({ path: resolve(SCREENS_DIR, `checkout-validation-${width}.png`), fullPage: true })

      // 5. Fill valid contact & US shipping address (using accessible Listbox for State, zero native <select>)
      await expect(page.locator("select")).toHaveCount(0)
      await page.getByTestId("checkout-email").fill(shopperEmail)
      await page.getByTestId("checkout-first-name").fill("Jamie")
      await page.getByTestId("checkout-last-name").fill("Rivera")
      await page.getByTestId("checkout-address1").fill("742 Evergreen Terrace")
      await page.getByTestId("checkout-city").fill("Austin")
      await page.getByTestId("checkout-state").click()
      await page.getByRole("option", { name: "Texas" }).click()
      await page.getByTestId("checkout-postal").fill("78701")

      await page.getByTestId("step1-continue").click()

      // Step 1 collapses to summary; Step 2 opens with shipping option and delivery date estimate
      await expect(page.getByTestId("step1-summary")).toBeVisible()
      await expect(page.getByTestId("step1-summary")).toContainText(shopperEmail)
      await expect(page.getByTestId("shipping-option-card").first()).toBeVisible()
      await expect(page.getByTestId("shipping-estimate").first()).toContainText("Estimated arrival")
      await page.screenshot({ path: resolve(SCREENS_DIR, `checkout-delivery-${width}.png`), fullPage: true })

      // 6. Confirm delivery method -> Step 2 collapses; Step 3 opens with manual-test & review
      await page.getByTestId("step2-continue").click()
      await expect(page.getByTestId("step2-summary")).toBeVisible()
      await expect(page.getByTestId("payment-provider-manual-test")).toBeVisible()
      await expect(page.getByTestId("checkout-review-box")).toBeVisible()

      // T16: No element inside the payment step is wider than its card (especially on phones)
      const paymentOverflow = await page.evaluate(() => {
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
              cls: el.className,
              text: (el.textContent || "").trim().slice(0, 60),
              elWidth: Math.round(rect.width),
              cardWidth: Math.round(stepRect.width),
              elRight: Math.round(rect.right),
              cardRight: Math.round(stepRect.right),
            })
          }
        }
        for (const pCard of stepCard.querySelectorAll<HTMLElement>('[data-testid^="payment-provider-"]')) {
          const pRect = pCard.getBoundingClientRect()
          for (const child of pCard.querySelectorAll<HTMLElement>("*")) {
            const cRect = child.getBoundingClientRect()
            if (cRect.width === 0 && cRect.height === 0) continue
            if (cRect.width > pRect.width + 1 || cRect.right > pRect.right + 1) {
              issues.push({
                scope: pCard.getAttribute("data-testid"),
                tag: child.tagName,
                text: (child.textContent || "").trim().slice(0, 60),
                elWidth: Math.round(cRect.width),
                cardWidth: Math.round(pRect.width),
              })
            }
          }
        }
        return issues
      })
      expect(paymentOverflow, `Payment step overflow on ${width}px: ${JSON.stringify(paymentOverflow)}`).toEqual([])

      // Ensure no raw card inputs exist anywhere in checkout DOM
      await expect(page.locator('input[autocomplete="cc-number"], input[name*="card"]')).toHaveCount(0)
      await expect(page.getByTestId("place-order-btn")).not.toContainText("$0.00")
      if (mode === "desktop") {
        await expect(page.getByTestId("summary-shipping-desktop")).toContainText("$6.95")
        await expect(page.getByTestId("summary-tax-desktop")).not.toHaveText("$0.00")
      }
      await page.evaluate(() => window.scrollTo(0, 0))
      await page.screenshot({ path: resolve(SCREENS_DIR, `checkout-review-${width}.png`), fullPage: true })

      // 7. Place order -> lands on /order/<id> confirmation page
      await page.getByTestId("place-order-btn").click()
      await page.waitForURL("**/order/order_*", { timeout: 30000 })
      await expect(page.getByTestId("order-confirmation-page")).toBeVisible()
      await expect(page.locator("h1")).toHaveCount(1)
      await expect(page.getByTestId("confirmation-line-item")).toHaveCount(2)
      await expect(page.getByTestId("confirmation-item-preview").first()).toBeVisible()
      await expect(page.getByTestId("confirmation-email")).toContainText(shopperEmail)

      const orderNumberText = (await page.getByTestId("confirmation-order-number").textContent()) || ""
      const matchNum = orderNumberText.match(/#?(\d+)/)
      expect(matchNum, `Expected numeric order number in "${orderNumberText}"`).toBeTruthy()
      const orderNumber = matchNum![1]

      await page.screenshot({
        path: resolve(SCREENS_DIR, `order-confirmation-${width}.png`),
        fullPage: true,
      })

      // 8. Verify confirmation email .html file was written to logs/mail/ with personalised preview
      expect(existsSync(MAIL_LOG_DIR)).toBe(true)
      // Newest first: a rebuilt database starts its order numbers again.
      const mailFiles = readdirSync(MAIL_LOG_DIR).filter((f) => f.endsWith(".html")).sort().reverse()
      const matchingEmail = mailFiles.find((f) => f.endsWith(`-order-${orderNumber}.html`))
      expect(matchingEmail, `Expected email file for order ${orderNumber} in logs/mail/`).toBeTruthy()
      const emailHtml = readFileSync(resolve(MAIL_LOG_DIR, matchingEmail!), "utf8")
      expect(emailHtml).toContain(`#${orderNumber}`)
      // The preview travels as an image inside the message: mail clients strip inline SVG.
      expect(emailHtml).toContain('src="data:image/jpeg;base64,')
      expect(emailHtml).not.toMatch(/(?:src|href)="\//)
      expect(emailHtml).toContain(shopperEmail)

      // 9. Order tracking lookup: wrong email reveals nothing; right email shows timeline
      await page.goto("/track-order", { waitUntil: "networkidle" })
      await expect(page.locator("h1")).toHaveCount(1)

      await page.getByTestId("track-order-number").fill(orderNumber)
      await page.getByTestId("track-email").fill("wrong-person@example.com")
      await page.getByTestId("track-submit").click()
      await expect(page.getByTestId("track-error")).toBeVisible()
      await expect(page.getByTestId("track-result")).toHaveCount(0)

      await page.getByTestId("track-email").fill(shopperEmail)
      await page.getByTestId("track-submit").click()
      await expect(page.getByTestId("track-result")).toBeVisible()
      await expect(page.getByTestId("timeline-step-placed")).toBeVisible()
      await expect(page.getByTestId("timeline-step-in_production")).toBeVisible()
      await expect(page.getByTestId("timeline-step-shipped")).toBeVisible()
      await expect(page.getByTestId("timeline-step-delivered")).toBeVisible()
      await page.screenshot({
        path: resolve(SCREENS_DIR, `track-order-${width}.png`),
        fullPage: true,
      })
    })
  })
}

test("server-side price recalculation ignores tampered totals and idempotency key returns first order", async ({
  request,
}) => {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(PUBLISHABLE_KEY ? { "x-publishable-api-key": PUBLISHABLE_KEY } : {}),
  }

  // 1. Fetch regions & a plain hoodie variant from live backend
  const regionsRes = await request.get(`${BACKEND_URL}/store/regions`, { headers })
  expect(regionsRes.ok()).toBe(true)
  const regionsJson = (await regionsRes.json()) as { regions: Array<{ id: string }> }
  const regionId = regionsJson.regions[0].id

  const searchRes = await request.get(`${BACKEND_URL}/store/pod/search?type=hoodie`, { headers })
  expect(searchRes.ok()).toBe(true)
  const searchJson = (await searchRes.json()) as { hits: Array<{ id: string; handle: string }> }
  const hoodieHandle = searchJson.hits[0].handle

  const prodRes = await request.get(
    `${BACKEND_URL}/store/pod/products/${encodeURIComponent(hoodieHandle)}`,
    { headers }
  )
  expect(prodRes.ok()).toBe(true)
  const prodJson = (await prodRes.json()) as {
    product: { variants: Array<{ id: string; price: number }> }
  }
  const variant = prodJson.product.variants[0]
  expect(variant.price).toBeGreaterThan(10)

  // 2. Create cart & add variant (server mints _checkout_secret_hash per N23b)
  const cartRes = await request.post(`${BACKEND_URL}/store/pod/carts`, {
    headers,
    data: {
      region_id: regionId,
    },
  })
  expect(cartRes.ok()).toBe(true)
  const cartJson = (await cartRes.json()) as {
    cart: { id: string }
    checkout_secret: string
  }
  const cartId = cartJson.cart.id
  const checkoutSecret = cartJson.checkout_secret

  const addRes = await request.post(`${BACKEND_URL}/store/pod/carts/${cartId}/items`, {
    headers,
    data: { items: [{ variant_id: variant.id, quantity: 1 }] },
  })
  expect(addRes.ok()).toBe(true)

  // 3. Save address & shipping
  const addrRes = await request.post(`${BACKEND_URL}/store/pod/checkout/contact-address`, {
    headers,
    data: {
      cart_id: cartId,
      email: `tamper-check-${Date.now()}@example.com`,
      marketing_consent: false,
      shipping_address: {
        first_name: "Alex",
        last_name: "TamperTest",
        address_1: "100 Congress Ave",
        city: "Austin",
        province: "TX",
        postal_code: "78701",
        country_code: "us",
      },
    },
  })
  expect(addrRes.ok()).toBe(true)
  const addrJson = (await addrRes.json()) as {
    checkout: { shipping_options: Array<{ id: string }> }
  }
  const shipOptId = addrJson.checkout.shipping_options[0].id

  const shipRes = await request.post(`${BACKEND_URL}/store/pod/checkout/shipping`, {
    headers,
    data: { cart_id: cartId, option_id: shipOptId },
  })
  expect(shipRes.ok()).toBe(true)

  // 4. Reject raw card data on payment-session
  const cardRejectRes = await request.post(`${BACKEND_URL}/store/pod/checkout/payment-session`, {
    headers,
    data: { cart_id: cartId, card_number: "4242424242424242" },
  })
  expect(cardRejectRes.status()).toBe(400)

  // 5. Idempotent payment-session creation
  const payIdemKey = `e2e-pay-${Date.now()}`
  const pay1 = await request.post(`${BACKEND_URL}/store/pod/checkout/payment-session`, {
    headers: { ...headers, "Idempotency-Key": payIdemKey },
    data: { cart_id: cartId, provider_id: "pp_manual-test_dev", amount: 0.01, total: 0.01 },
  })
  expect(pay1.ok()).toBe(true)
  const pay1Json = (await pay1.json()) as { payment_session: { id: string; amount: number } }
  expect(pay1Json.payment_session.amount).toBeGreaterThan(variant.price)

  const pay2 = await request.post(`${BACKEND_URL}/store/pod/checkout/payment-session`, {
    headers: { ...headers, "Idempotency-Key": payIdemKey },
    data: { cart_id: cartId, provider_id: "pp_manual-test_dev", amount: 0.01, total: 0.01 },
  })
  expect(pay2.ok()).toBe(true)
  expect(pay2.headers()["x-idempotent-replay"]).toBe("true")
  const pay2Json = (await pay2.json()) as { payment_session: { id: string } }
  expect(pay2Json.payment_session.id).toBe(pay1Json.payment_session.id)

  // 6. Tamper with total/unit_price on complete AND replay with same Idempotency-Key
  const compIdemKey = `e2e-complete-${Date.now()}`
  const comp1 = await request.post(`${BACKEND_URL}/store/pod/checkout/complete`, {
    headers: {
      ...headers,
      "Idempotency-Key": compIdemKey,
      "x-cart-checkout-secret": checkoutSecret,
    },
    data: {
      cart_id: cartId,
      provider_id: "pp_manual-test_dev",
      total: 0.01,
      subtotal: 0.01,
      unit_price: 0.01,
      shipping_total: 0,
      tax_total: 0,
    },
  })
  expect(comp1.ok()).toBe(true)
  const comp1Json = (await comp1.json()) as {
    type: string
    order: { order_id: string; total: number; subtotal: number }
  }
  expect(comp1Json.type).toBe("order")
  // Server ignored 0.01 tamper and used real server price (> variant.price because of shipping + tax)
  expect(comp1Json.order.subtotal).toBeGreaterThanOrEqual(variant.price)
  expect(comp1Json.order.total).toBeGreaterThan(variant.price)

  // Replay returns the exact first order without error or duplication
  const comp2 = await request.post(`${BACKEND_URL}/store/pod/checkout/complete`, {
    headers: {
      ...headers,
      "Idempotency-Key": compIdemKey,
      "x-cart-checkout-secret": checkoutSecret,
    },
    data: { cart_id: cartId, provider_id: "pp_manual-test_dev" },
  })
  expect(comp2.ok()).toBe(true)
  expect(comp2.headers()["x-idempotent-replay"]).toBe("true")
  const comp2Json = (await comp2.json()) as { order: { order_id: string } }
  expect(comp2Json.order.order_id).toBe(comp1Json.order.order_id)
})
