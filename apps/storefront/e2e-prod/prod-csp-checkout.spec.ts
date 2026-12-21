import { expect, test } from "@playwright/test"

/**
 * Item 12 (F22) + Item 13:
 * Runs the full `manual-test` buy flow against the production build (`NODE_ENV=production`)
 * behind Caddy with the production nonce-based CSP header active (and `ALLOW_LOCAL_MANUAL_TEST_PAYMENT=1`
 * on `DOMAIN=localhost`), failing on ANY CSP violation in the console or `securitypolicyviolation` event.
 */
test("production CSP full manual-test buy flow executes with zero CSP violations and zero placeholder metadata", async ({
  page,
}) => {
  const cspConsoleErrors: string[] = []
  const pageErrors: string[] = []

  await page.addInitScript(() => {
    const list: Array<{ violatedDirective: string; blockedURI: string; sourceFile: string }> = []
    ;(window as unknown as { __cspViolations: typeof list }).__cspViolations = list
    document.addEventListener("securitypolicyviolation", (ev) => {
      list.push({
        violatedDirective: ev.violatedDirective,
        blockedURI: ev.blockedURI,
        sourceFile: ev.sourceFile,
      })
    })
  })

  page.on("console", (msg) => {
    const text = msg.text()
    if (
      msg.type() === "error" ||
      /content security policy|refused to (load|execute|connect|frame|apply)|csp/i.test(text)
    ) {
      cspConsoleErrors.push(`[${msg.type()}] ${text}`)
    }
  })

  page.on("pageerror", (err) => {
    pageErrors.push(err.message)
  })

  function assertProductionCspHeader(cspHeader: string | undefined, url: string) {
    expect(cspHeader, `Expected Content-Security-Policy header on ${url}`).toBeTruthy()
    const scriptMatch = cspHeader!.match(/script-src\s+([^;]+)/i)
    expect(scriptMatch, `Expected script-src directive in CSP on ${url}`).toBeTruthy()
    expect(scriptMatch![1]).toContain("nonce-")
    expect(scriptMatch![1]).not.toContain("unsafe-inline")
    expect(scriptMatch![1]).not.toContain("unsafe-eval")
  }

  // 1. Home page with production CSP
  const homeRes = await page.goto("/", { waitUntil: "networkidle" })
  expect(homeRes?.status()).toBe(200)
  assertProductionCspHeader(homeRes?.headers()["content-security-policy"], "/")

  // 2. Category -> Product page (personalised ornament) -> fill personalizer -> add to cart
  const shopRes = await page.goto("/shop/ornament", { waitUntil: "networkidle" })
  expect(shopRes?.status()).toBe(200)
  assertProductionCspHeader(shopRes?.headers()["content-security-policy"], "/shop/ornament")

  const href = await page.locator('[data-testid="product-card"] a').first().getAttribute("href")
  expect(href).toBeTruthy()

  const prodRes = await page.goto(href!, { waitUntil: "networkidle" })
  expect(prodRes?.status()).toBe(200)
  assertProductionCspHeader(prodRes?.headers()["content-security-policy"], href!)
  await expect(page.locator("pod-personalizer")).toBeVisible()

  const inputs = page.locator("pod-personalizer input[data-input]:visible")
  const inputCount = await inputs.count()
  expect(inputCount).toBeGreaterThanOrEqual(1)
  for (let i = 0; i < inputCount; i += 1) {
    const inp = inputs.nth(i)
    const maxAttr = await inp.getAttribute("maxlength")
    const maxLen = maxAttr ? Number.parseInt(maxAttr, 10) : 16
    await inp.fill((i === 0 ? "CSP Test" : "2026").slice(0, maxLen))
  }

  await page.getByTestId("add-to-cart").click()
  await expect(page.getByTestId("cart-drawer")).toBeVisible()

  // 3. Navigate to /checkout -> verify production CSP AND zero serialized "placeholder" (Item 13)
  const checkoutRes = await page.goto("/checkout", { waitUntil: "networkidle" })
  expect(checkoutRes?.status()).toBe(200)
  assertProductionCspHeader(checkoutRes?.headers()["content-security-policy"], "/checkout")

  const rawCheckoutHtml = await checkoutRes!.text()
  const htmlWithoutInputPlaceholderAttr = rawCheckoutHtml.replace(/\bplaceholder="[^"]*"/g, "")
  expect(htmlWithoutInputPlaceholderAttr.toLowerCase()).not.toContain("placeholder")

  // 4. Complete full guest checkout with manual-test payment provider
  const shopperEmail = `csp-prod-${Date.now()}@example.com`
  await expect(page.getByTestId("checkout-step-1")).toBeVisible()
  await page.getByTestId("checkout-email").fill(shopperEmail)
  await page.getByTestId("checkout-first-name").fill("Morgan")
  await page.getByTestId("checkout-last-name").fill("Chen")
  await page.getByTestId("checkout-address1").fill("100 Congress Ave")
  await page.getByTestId("checkout-city").fill("Austin")
  await page.getByTestId("checkout-state").click()
  await page.getByRole("option", { name: "Texas" }).click()
  await page.getByTestId("checkout-postal").fill("78701")
  await page.getByTestId("step1-continue").click()

  await expect(page.getByTestId("shipping-option-card").first()).toBeVisible()
  await page.getByTestId("step2-continue").click()

  await expect(page.getByTestId("payment-provider-manual-test")).toBeVisible()
  await page.getByTestId("place-order-btn").click()

  await page.waitForURL("**/order/order_*", { timeout: 30_000 })
  await expect(page.getByTestId("order-confirmation-page")).toBeVisible()
  await expect(page.getByTestId("confirmation-email")).toContainText(shopperEmail)
  await expect(page.getByTestId("confirmation-item-preview").first()).toBeVisible()

  const domViolations = await page.evaluate(
    () => (window as unknown as { __cspViolations?: unknown[] }).__cspViolations || []
  )

  expect(domViolations, `DOM securitypolicyviolation events: ${JSON.stringify(domViolations)}`).toEqual([])
  expect(cspConsoleErrors, `Console CSP/errors: ${cspConsoleErrors.join("\n")}`).toEqual([])
  expect(pageErrors, `Uncaught page errors: ${pageErrors.join("\n")}`).toEqual([])
})
