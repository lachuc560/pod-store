import { execFileSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { resolve } from "node:path"
import { expect, test, type Page } from "@playwright/test"

const FAKE = process.env.FAKE_PAYMENTS_URL || "http://localhost:59190"
const DB = process.env.PAYMENTS_DB || "podstore_payments_test"
const SCREENS = resolve(process.cwd(), "../../docs/screens/payments")
mkdirSync(SCREENS, { recursive: true })

type LogRow = { kind: string; amount?: string | number; intent?: string; order?: string }

async function fake<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${FAKE}${path}`, {
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
  })
  return (await res.json()) as T
}
const providerLog = async () => (await fake<{ log: LogRow[] }>("/__test/log")).log

function sql(query: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", "podstore-postgres-1", "psql", "-U", "podstore", "-d", DB, "-At", "-c", query],
    { encoding: "utf8" }
  ).trim()
}
function orderMoney(email: string) {
  const row = sql(
    `select o.id, o.status, pc.status, coalesce(pc.captured_amount,0), coalesce(pc.refunded_amount,0), pc.amount
       from "order" o join order_payment_collection l on l.order_id=o.id join payment_collection pc on pc.id=l.payment_collection_id
      where o.email='${email}' order by o.created_at`
  )
  return row
    .split("\n")
    .filter(Boolean)
    .map((r) => {
      const [id, status, payment, captured, refunded, amount] = r.split("|")
      return { id, status, payment, captured: Number(captured), refunded: Number(refunded), amount: Number(amount) }
    })
}

/** Plays Stripe.js: draws a card input and confirms against the stand-in. */
async function installStripe(page: Page) {
  await page.route("https://js.stripe.com/v3/", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `window.Stripe = function () {
        async function call(path, body) {
          const r = await fetch("https://api.stripe.com" + path, { method: body ? "POST" : "GET", body });
          return r.json();
        }
        return {
          elements(opts) {
            window.__stripeSecret = opts.clientSecret;
            const handlers = {};
            return {
              create() {
                let el;
                return {
                  mount(host) {
                    el = document.createElement("input");
                    el.setAttribute("aria-label", "Card number");
                    el.id = "fake-card";
                    host.appendChild(el);
                    setTimeout(() => handlers.ready && handlers.ready(), 50);
                  },
                  unmount() { el && el.remove(); },
                  destroy() { el && el.remove(); },
                  on(name, fn) { handlers[name] = fn; },
                };
              },
              async submit() {
                const v = document.getElementById("fake-card").value;
                return v ? {} : { error: { message: "Your card number is incomplete." } };
              },
            };
          },
          async confirmPayment({ confirmParams }) {
            window.__stripeConfirm = confirmParams;
            const v = document.getElementById("fake-card").value;
            const pi = window.__stripeSecret.split("_secret_")[0];
            const j = await call("/v1/payment_intents/" + pi + "/confirm", "card=" + v);
            return j.error ? { error: j.error } : { paymentIntent: j };
          },
          async retrievePaymentIntent(secret) {
            return { paymentIntent: await call("/v1/payment_intents/" + secret.split("_secret_")[0]) };
          },
        };
      };`,
    })
  )
  await page.route("https://api.stripe.com/**", async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const res = await fetch(`${FAKE}${url.pathname}`, {
      method: req.method(),
      ...(req.postData() ? { body: req.postData() as string } : {}),
    })
    await route.fulfill({
      status: res.status,
      headers: { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json" },
      body: await res.text(),
    })
  })
}

async function toPaymentStep(page: Page, email: string) {
  await page.goto("/shop/hoodie", { waitUntil: "networkidle" })
  const href = await page.locator('[data-testid="product-card"] a').first().getAttribute("href")
  await page.goto(href!, { waitUntil: "networkidle" })
  await page.getByTestId("option-group-size").getByRole("radio", { name: /^L\b/ }).click()
  await page.getByTestId("add-to-cart").click()
  await expect(page.getByTestId("cart-drawer")).toBeVisible()
  await page.getByTestId("drawer-checkout").click()
  await page.waitForURL("**/checkout")
  await page.getByTestId("checkout-email").fill(email)
  await page.getByTestId("checkout-first-name").fill("Jamie")
  await page.getByTestId("checkout-last-name").fill("Rivera")
  await page.getByTestId("checkout-address1").fill("100 Congress Ave")
  await page.getByTestId("checkout-city").fill("Austin")
  await page.getByTestId("checkout-state").click()
  await page.getByRole("option", { name: "Texas" }).click()
  await page.getByTestId("checkout-postal").fill("78701")
  await page.getByTestId("step1-continue").click()
  await page.getByTestId("step2-continue").click()
  await expect(page.getByTestId("place-order-btn")).toBeVisible()
}

const mail = (tag: string) => `pay-${tag}-${Date.now()}@example.com`
const cents = (n: number) => Math.round(n * 100)

function clearTestRateLimits(): void {
  execFileSync(
    "docker",
    [
      "exec",
      "podstore-redis-1",
      "redis-cli",
      "-n",
      "5",
      "EVAL",
      "for _, k in ipairs(redis.call('KEYS', 'pod:rl:*')) do redis.call('DEL', k) end; return 0",
      "0",
    ],
    { encoding: "utf8" }
  )
}

// Each test models an independent shopper; isolate fake-provider flags and Redis DB 5 rate-limit keys between tests.
test.beforeEach(async () => {
  await fake("/__test/flags", {
    paypalDecline: false,
    paypalPending: false,
    paypalLoseCapture: false,
    paypalReadsFail: 0,
    stripeCaptureFailures: 0,
  })
  clearTestRateLimits()
})

test.describe("Stripe", () => {
  test.beforeEach(({ page }) => installStripe(page))

  test("card is authorized first and captured only after the order exists", async ({ page }) => {
    const email = mail("card")
    await toPaymentStep(page, email)
    const panel = page.getByTestId("stripe-panel")
    await expect(panel).toHaveAttribute("data-state", "ready")

    // Incomplete card: nothing leaves the page.
    await page.getByTestId("place-order-btn").click()
    await expect(page.getByTestId("checkout-place-error")).toContainText("incomplete")
    expect(orderMoney(email)).toHaveLength(0)
    await page.screenshot({ path: `${SCREENS}/stripe-390.png`, fullPage: true })

    await page.locator("#fake-card").fill("ok")
    await page.getByTestId("place-order-btn").click()
    await page.waitForURL("**/order/**")

    await expect.poll(() => orderMoney(email)[0]?.captured ?? 0, { timeout: 30_000 }).toBeGreaterThan(0)
    const [order] = orderMoney(email)
    expect(cents(order.captured)).toBe(cents(order.amount))
    const intent = sql(
      `select p.data->>'id' from payment p join order_payment_collection l on l.payment_collection_id=p.payment_collection_id where l.order_id='${order.id}'`
    )
    const kinds = (await providerLog()).filter((l) => l.intent === intent)
    expect(kinds.map((k) => k.kind)).toEqual(["stripe.requires_capture", "stripe.capture"])
    expect(kinds[1].amount).toBe(cents(order.amount))
    // Billing identity goes to Stripe; the gift's delivery address does not.
    const sent = await page.evaluate(() => (window as never as { __stripeConfirm?: unknown }).__stripeConfirm ?? null)
    expect(JSON.stringify(sent ?? {})).not.toContain("Congress")
  })

  test("a declined card shows Stripe's reason, creates no order, and another card works", async ({ page }) => {
    const email = mail("declined")
    await toPaymentStep(page, email)
    await expect(page.getByTestId("stripe-panel")).toHaveAttribute("data-state", "ready")
    await page.locator("#fake-card").fill("declined")
    await page.getByTestId("place-order-btn").click()
    await expect(page.getByTestId("checkout-place-error")).toContainText("declined")
    expect(orderMoney(email)).toHaveLength(0)
    await page.locator("#fake-card").fill("ok")
    await page.getByTestId("place-order-btn").click()
    await page.waitForURL("**/order/**")
    expect(orderMoney(email)).toHaveLength(1)
  })

  test("a failed capture is retried by the job until the money arrives", async ({ page }) => {
    const email = mail("retry")
    await toPaymentStep(page, email)
    await expect(page.getByTestId("stripe-panel")).toHaveAttribute("data-state", "ready")
    await fake("/__test/flags", { stripeCaptureFailures: 1 })
    await page.locator("#fake-card").fill("ok")
    await page.getByTestId("place-order-btn").click()
    await page.waitForURL("**/order/**")
    test.setTimeout(260_000)
    await expect.poll(() => orderMoney(email)[0]?.captured ?? 0, { timeout: 180_000, intervals: [5000] }).toBeGreaterThan(0)
  })

  test("closing the tab after paying still creates exactly one order (webhook)", async ({ page }) => {
    const email = mail("closed")
    await toPaymentStep(page, email)
    await expect(page.getByTestId("stripe-panel")).toHaveAttribute("data-state", "ready")
    // The page dies between the card approval and our completion request.
    await page.route("**/api/checkout/complete", (route) => route.abort())
    await page.locator("#fake-card").fill("ok")
    await page.getByTestId("place-order-btn").click()
    await expect(page.getByTestId("checkout-place-error")).toBeVisible()
    const intent = (await page.evaluate(() => (window as never as { __stripeSecret: string }).__stripeSecret)).split("_secret_")[0]
    await page.close()
    expect(orderMoney(email)).toHaveLength(0)

    const hook = await fake<{ status: number }>("/__test/stripe/webhook", {
      type: "payment_intent.amount_capturable_updated",
      intent,
    })
    expect(hook.status).toBe(200)
    await expect.poll(() => orderMoney(email).length, { timeout: 60_000 }).toBe(1)
    await expect.poll(() => orderMoney(email)[0]?.captured ?? 0, { timeout: 60_000 }).toBeGreaterThan(0)
    // Stripe also reports the capture. It must not create or charge anything again.
    await fake("/__test/stripe/webhook", { type: "payment_intent.succeeded", intent })
    await new Promise((r) => setTimeout(r, 20_000))
    expect(orderMoney(email)).toHaveLength(1)
    expect((await providerLog()).filter((l) => l.intent === intent && l.kind === "stripe.capture")).toHaveLength(1)
  })

  test("a promo code after the card form opened replaces the payment with the new total", async ({ page }) => {
    const email = mail("promo")
    const code = sql("select code from promotion where status='active' and is_automatic=false and deleted_at is null order by created_at limit 1")
    test.skip(!code, "no active promo code in this database")
    await toPaymentStep(page, email)
    await expect(page.getByTestId("stripe-panel")).toHaveAttribute("data-state", "ready")
    const before = await page.evaluate(() => (window as never as { __stripeSecret: string }).__stripeSecret)
    await page.getByTestId("mobile-summary-toggle").click()
    await page.getByTestId("promo-input-mobile").fill(code)
    await page.getByTestId("promo-apply-mobile").click()
    await expect
      .poll(() => page.evaluate(() => (window as never as { __stripeSecret: string }).__stripeSecret), { timeout: 30_000 })
      .not.toBe(before)
    await expect(page.getByTestId("stripe-panel")).toHaveAttribute("data-state", "ready")
    await page.locator("#fake-card").fill("ok")
    await page.getByTestId("place-order-btn").click()
    await page.waitForURL("**/order/**")
    await expect.poll(() => orderMoney(email)[0]?.captured ?? 0, { timeout: 30_000 }).toBeGreaterThan(0)
    const [order] = orderMoney(email)
    expect(cents(order.captured)).toBe(cents(order.amount))
  })

  test("the card form explains itself when Stripe.js is blocked, and recovers", async ({ page }) => {
    await page.unroute("https://js.stripe.com/v3/")
    await page.route("https://js.stripe.com/v3/", (route) => route.abort())
    await toPaymentStep(page, mail("blocked"))
    await expect(page.getByTestId("stripe-panel")).toHaveAttribute("data-state", "failed")
    await page.unroute("https://js.stripe.com/v3/")
    await installStripe(page)
    await page.getByTestId("stripe-retry").click()
    await expect(page.getByTestId("stripe-panel")).toHaveAttribute("data-state", "ready")
  })

  test("Stripe's webhook and the shopper finishing at the same moment make one order", async ({ page }) => {
    test.setTimeout(240_000)
    for (const delay of [0, 4000, 4800]) {
      const email = mail(`race${delay}`)
      await page.context().clearCookies()
      await toPaymentStep(page, email)
      await expect(page.getByTestId("stripe-panel")).toHaveAttribute("data-state", "ready")
      const intent = (await page.evaluate(() => (window as never as { __stripeSecret: string }).__stripeSecret)).split("_secret_")[0]
      // Medusa handles the webhook in the worker about 5 seconds after it arrives.
      await page.route(
        "**/api/checkout/complete",
        async (route) => {
          await fake("/__test/stripe/webhook", { type: "payment_intent.amount_capturable_updated", intent })
          await new Promise((r) => setTimeout(r, delay))
          await route.continue()
        },
        { times: 1 }
      )
      await page.locator("#fake-card").fill("ok")
      await page.getByTestId("place-order-btn").click()
      await page.waitForURL("**/order/**")
      await page.waitForTimeout(8000)
      expect(orderMoney(email), `delay ${delay}`).toHaveLength(1)
      expect((await providerLog()).filter((l) => l.intent === intent && l.kind === "stripe.capture")).toHaveLength(1)
    }
  })

  test("a lost answer after the order is placed leads back to that order, not to a new charge", async ({ page }) => {
    const email = mail("lostreply")
    await toPaymentStep(page, email)
    await expect(page.getByTestId("stripe-panel")).toHaveAttribute("data-state", "ready")
    const cookies = await page.context().cookies()
    await page.route(
      "**/api/checkout/complete",
      async (route) => {
        await route.fetch()
        // A lost answer also loses its cookies, so put back what the browser had.
        await page.context().clearCookies()
        await page.context().addCookies(cookies)
        await route.abort()
      },
      { times: 1 }
    )
    await page.locator("#fake-card").fill("ok")
    await page.getByTestId("place-order-btn").click()
    await expect(page.getByTestId("checkout-place-error")).toBeVisible()
    expect(orderMoney(email)).toHaveLength(1)
    await page.getByTestId("place-order-btn").click()
    await page.waitForURL("**/order/**")
    expect(orderMoney(email)).toHaveLength(1)
  })

  test("a server crash halfway through a capture or a refund heals itself", async ({ page }) => {
    test.setTimeout(300_000)
    const email = mail("crash")
    await toPaymentStep(page, email)
    await expect(page.getByTestId("stripe-panel")).toHaveAttribute("data-state", "ready")
    await fake("/__test/flags", { stripeCaptureFailures: 1000 })
    await page.locator("#fake-card").fill("ok")
    await page.getByTestId("place-order-btn").click()
    await page.waitForURL("**/order/**")
    // What a crash leaves behind: Medusa's capture row, and no answer from Stripe.
    const pay = `(select p.id from payment p join order_payment_collection l on l.payment_collection_id=p.payment_collection_id join "order" o on o.id=l.order_id where o.email='${email}')`
    sql(`insert into capture (id, amount, raw_amount, payment_id, created_at, updated_at)
         select 'capt_crash${Date.now()}', amount, raw_amount, id, now() - interval '10 minutes', now() - interval '10 minutes' from payment where id=${pay}`)
    await fake("/__test/flags", { stripeCaptureFailures: 0 })
    await expect
      .poll(() => sql(`select captured_at is not null from payment where id=${pay}`), { timeout: 180_000, intervals: [5000] })
      .toBe("t")
    const [order] = orderMoney(email)
    expect(cents(order.captured)).toBe(cents(order.amount))

    sql(`insert into refund (id, amount, raw_amount, payment_id, status, idempotency_key, created_at, updated_at)
         select 'ref_crash${Date.now()}', amount, raw_amount, id, 'pending', 'order-cancel:' || id || ':' || trim_scale(amount), now() - interval '20 minutes', now() - interval '20 minutes' from payment where id=${pay}`)
    const before = (await providerLog()).filter((l) => l.kind === "stripe.refund").length
    const display = sql(`select display_id from "order" where id='${order.id}'`)
    const status = await page.evaluate(
      async (n) =>
        (await fetch("/api/orders/cancel", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ order_number: n }),
        })).status,
      display
    )
    expect(status).toBe(200)
    expect((await providerLog()).filter((l) => l.kind === "stripe.refund")).toHaveLength(before + 1)
    expect(sql(`select string_agg(status, ',') from refund where deleted_at is null and payment_id=${pay}`)).toBe("succeeded")
  })

  test("self-cancel sends the money back through Stripe", async ({ page }) => {
    const email = mail("refund")
    await toPaymentStep(page, email)
    await expect(page.getByTestId("stripe-panel")).toHaveAttribute("data-state", "ready")
    await page.locator("#fake-card").fill("ok")
    await page.getByTestId("place-order-btn").click()
    await page.waitForURL("**/order/**")
    await expect.poll(() => orderMoney(email)[0]?.captured ?? 0, { timeout: 30_000 }).toBeGreaterThan(0)
    const [order] = orderMoney(email)
    const display = sql(`select display_id from "order" where id='${order.id}'`)
    const res = await page.evaluate(
      async (n) =>
        (await fetch("/api/orders/cancel", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ order_number: n }),
        })).status,
      display
    )
    expect(res).toBe(200)
    await expect.poll(() => orderMoney(email)[0].refunded, { timeout: 30_000 }).toBe(order.amount)
    expect(orderMoney(email)[0].status).toBe("canceled")
    expect((await providerLog()).filter((l) => l.kind === "stripe.refund").at(-1)?.amount).toBe(cents(order.amount))
  })
})

test.describe("PayPal", () => {
  async function choosePayPal(page: Page) {
    await page.getByTestId("payment-provider-paypal").click()
    await expect(page.getByTestId("place-order-btn")).toContainText("Continue to PayPal")
    await expect(page.getByTestId("place-order-btn")).toBeEnabled()
  }

  test("approve on PayPal, come back, get charged once and land on the order", async ({ page }) => {
    const email = mail("paypal")
    await toPaymentStep(page, email)
    await choosePayPal(page)
    await page.getByTestId("place-order-btn").click()
    await page.waitForURL("**/paypal/approve**")
    expect((await providerLog()).filter((l) => l.kind === "paypal.capture")).toHaveLength(0)
    await page.locator("#approve").click()
    await page.waitForURL("**/order/**")
    const [order] = orderMoney(email)
    expect(cents(order.captured)).toBe(cents(order.amount))
    const captures = (await providerLog()).filter((l) => l.kind === "paypal.capture")
    expect(captures).toHaveLength(1)
    expect(cents(Number(captures[0].amount))).toBe(cents(order.amount))
  })

  test("cancelling on PayPal returns to the payment step with nothing charged", async ({ page }) => {
    const email = mail("ppcancel")
    await toPaymentStep(page, email)
    await choosePayPal(page)
    await page.getByTestId("place-order-btn").click()
    await page.locator("#cancel").click()
    await page.waitForURL("**/checkout")
    await expect(page.getByTestId("checkout-place-error")).toContainText("Nothing was charged")
    await page.screenshot({ path: `${SCREENS}/paypal-cancelled-390.png`, fullPage: true })
    expect(orderMoney(email)).toHaveLength(0)
    // The same page can still pay.
    await page.getByTestId("place-order-btn").click()
    await page.locator("#approve").click()
    await page.waitForURL("**/order/**")
    expect(orderMoney(email)).toHaveLength(1)
  })

  test("a decline at capture creates no order", async ({ page }) => {
    const email = mail("ppdecline")
    await toPaymentStep(page, email)
    await choosePayPal(page)
    await fake("/__test/flags", { paypalDecline: true })
    await page.getByTestId("place-order-btn").click()
    await page.locator("#approve").click()
    await expect(page.getByTestId("checkout-place-error")).toContainText("not approved")
    expect(orderMoney(email)).toHaveLength(0)
  })

  test("PayPal takes the money but its answer is lost: the shopper is charged once", async ({ page }) => {
    const email = mail("pplost")
    await toPaymentStep(page, email)
    await choosePayPal(page)
    const captures = async () => (await providerLog()).filter((l) => l.kind === "paypal.capture").length
    const before = await captures()
    await fake("/__test/flags", { paypalLoseCapture: true })
    await page.getByTestId("place-order-btn").click()
    await page.locator("#approve").click()
    await expect(page.getByTestId("checkout-place-error")).toContainText("will not be charged twice")
    expect(orderMoney(email)).toHaveLength(0)
    await page.getByTestId("place-order-btn").click()
    await page.waitForURL("**/order/**")
    expect(orderMoney(email)).toHaveLength(1)
    expect(await captures()).toBe(before + 1)
  })

  test("a lost PayPal payment is refunded when the cart changes", async ({ page }) => {
    const email = mail("pplostcart")
    await toPaymentStep(page, email)
    await choosePayPal(page)
    await fake("/__test/flags", { paypalLoseCapture: true })
    await page.getByTestId("place-order-btn").click()
    await page.locator("#approve").click()
    await expect(page.getByTestId("checkout-place-error")).toContainText("will not be charged twice")
    const refunds = async () => (await providerLog()).filter((l) => l.kind === "paypal.refund").length
    const before = await refunds()
    const code = sql("select code from promotion where status='active' and is_automatic=false and deleted_at is null order by created_at limit 1")
    test.skip(!code, "no active promo code in this database")
    await page.getByTestId("mobile-summary-toggle").click()
    await page.getByTestId("promo-input-mobile").fill(code)
    await page.getByTestId("promo-apply-mobile").click()
    await expect.poll(refunds, { timeout: 30_000 }).toBe(before + 1)
  })

  test("a forged approval in the address bar does not create an order", async ({ page }) => {
    const email = mail("forged")
    await toPaymentStep(page, email)
    await choosePayPal(page)
    await page.goto("/checkout?paypal=approved&token=PPFORGED", { waitUntil: "networkidle" })
    await expect(page.getByTestId("checkout-place-error")).toBeVisible()
    expect(orderMoney(email)).toHaveLength(0)
  })

  test("a pending PayPal payment stays out of production until PAYMENT.CAPTURE.COMPLETED arrives", async ({ page }) => {
    const email = mail("pppending-ok")
    await toPaymentStep(page, email)
    await choosePayPal(page)
    await fake("/__test/flags", { paypalPending: true })
    await page.getByTestId("place-order-btn").click()
    await page.locator("#approve").click()
    await page.waitForURL("**/order/**")

    const [pendingOrder] = orderMoney(email)
    expect(pendingOrder).toBeTruthy()
    expect(pendingOrder.captured).toBe(0)
    expect(
      sql(
        `select ps.status from payment_session ps join order_payment_collection l on l.payment_collection_id=ps.payment_collection_id where l.order_id='${pendingOrder.id}' and ps.deleted_at is null`
      )
    ).toBe("pending_authorization")
    expect(
      Number(sql(`select count(*) from fulfil_request where order_id='${pendingOrder.id}' and deleted_at is null`))
    ).toBe(0)

    const captureId = sql(
      `select ps.data->>'capture_id' from payment_session ps join order_payment_collection l on l.payment_collection_id=ps.payment_collection_id where l.order_id='${pendingOrder.id}' and ps.deleted_at is null`
    )
    expect(captureId).toBeTruthy()
    const settle = await fake<{ status: number }>("/__test/paypal/settle", {
      capture: captureId,
      status: "COMPLETED",
    })
    expect(settle.status).toBe(200)

    await expect.poll(() => cents(orderMoney(email)[0]?.captured ?? 0), { timeout: 60_000 }).toBe(
      cents(pendingOrder.amount)
    )
    await expect
      .poll(
        () =>
          Number(sql(`select count(*) from fulfil_request where order_id='${pendingOrder.id}' and deleted_at is null`)),
        { timeout: 60_000 }
      )
      .toBe(1)
  })

  test("a pending PayPal payment denied via PAYMENT.CAPTURE.DENIED marks session error and lets the order cancel cleanly", async ({
    page,
  }) => {
    const email = mail("pppending-deny")
    await toPaymentStep(page, email)
    await choosePayPal(page)
    await fake("/__test/flags", { paypalPending: true })
    await page.getByTestId("place-order-btn").click()
    await page.locator("#approve").click()
    await page.waitForURL("**/order/**")

    const [pendingOrder] = orderMoney(email)
    expect(pendingOrder).toBeTruthy()
    expect(pendingOrder.captured).toBe(0)
    expect(
      Number(sql(`select count(*) from fulfil_request where order_id='${pendingOrder.id}' and deleted_at is null`))
    ).toBe(0)

    const displayId = sql(`select display_id from "order" where id='${pendingOrder.id}'`)
    const blockedCancel = await page.evaluate(
      async (n) =>
        (await fetch("/api/orders/cancel", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ order_number: n }),
        })).status,
      displayId
    )
    expect(blockedCancel).toBe(409)

    const captureId = sql(
      `select ps.data->>'capture_id' from payment_session ps join order_payment_collection l on l.payment_collection_id=ps.payment_collection_id where l.order_id='${pendingOrder.id}' and ps.deleted_at is null`
    )
    const settle = await fake<{ status: number }>("/__test/paypal/settle", {
      capture: captureId,
      status: "DECLINED",
    })
    expect(settle.status).toBe(200)

    await expect
      .poll(
        () =>
          sql(
            `select ps.status from payment_session ps join order_payment_collection l on l.payment_collection_id=ps.payment_collection_id where l.order_id='${pendingOrder.id}' and ps.deleted_at is null`
          ),
        { timeout: 30_000 }
      )
      .toBe("error")

    const cancelRes = await page.evaluate(
      async (n) =>
        (await fetch("/api/orders/cancel", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ order_number: n }),
        })).status,
      displayId
    )
    expect(cancelRes).toBe(200)
    const [afterCancel] = orderMoney(email)
    expect(afterCancel.status).toBe("canceled")
    expect(afterCancel.captured).toBe(0)
    expect(afterCancel.refunded).toBe(0)
    expect(
      Number(sql(`select count(*) from fulfil_request where order_id='${pendingOrder.id}' and deleted_at is null`))
    ).toBe(0)
  })
})
