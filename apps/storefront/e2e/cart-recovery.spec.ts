import { execFileSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { expect, test } from "@playwright/test"

const ROOT = resolve(__dirname, "../../..")
const MAIL = resolve(ROOT, "logs/mail")

function runReminders(hoursAhead: number) {
  execFileSync(
    resolve(ROOT, "apps/backend/node_modules/.bin/medusa"),
    ["exec", "./src/scripts/run-cart-reminders.ts", new Date(Date.now() + hoursAhead * 3_600_000).toISOString()],
    { cwd: resolve(ROOT, "apps/backend"), stdio: "pipe", timeout: 120_000 }
  )
}

/** Reminder emails written since `since` that belong to this cart (matched by its unique text). */
function reminderFor(text: string, since: number): string[] {
  return readdirSync(MAIL)
    .filter((f) => f.endsWith("-cart-reminder.html") && Number(f.split("-")[0]) >= since)
    .map((f) => readFileSync(resolve(MAIL, f), "utf8"))
    .filter((html) => html.includes(text))
}

test("an abandoned cart is emailed once, opens on another device, and the shopper can opt out", async ({ page, browser }) => {
  test.setTimeout(300_000)
  const since = Date.now()
  const name = `Fam ${since.toString(36).slice(-6)}`
  await page.goto("/shop/ornament", { waitUntil: "networkidle" })
  const href = await page.locator('[data-testid="product-card"] a').first().getAttribute("href")
  await page.goto(href!, { waitUntil: "networkidle" })
  const inputs = page.locator("pod-personalizer input[data-input]:visible")
  for (let i = 0; i < (await inputs.count()); i += 1) await inputs.nth(i).fill(i === 0 ? name : "2026")
  await page.getByTestId("add-to-cart").click()
  await page.getByTestId("drawer-checkout").click()
  await page.waitForURL("**/checkout")
  await page.getByTestId("checkout-email").fill(`cart-recovery-${since}@example.com`)
  await page.getByTestId("checkout-first-name").fill("Jamie")
  await page.getByTestId("checkout-last-name").fill("Rivera")
  await page.getByTestId("checkout-address1").fill("100 Congress Ave")
  await page.getByTestId("checkout-city").fill("Austin")
  await page.getByTestId("checkout-state").click()
  await page.getByRole("option", { name: "Texas" }).click()
  await page.getByTestId("checkout-postal").fill("78701")
  await page.getByTestId("checkout-marketing").check()
  await page.getByTestId("step1-continue").click()
  await expect(page.getByTestId("step2-continue")).toBeVisible()

  runReminders(1)
  expect(reminderFor(name, since), "nothing is sent before the waiting time").toHaveLength(0)
  runReminders(5)
  runReminders(6)
  const mails = reminderFor(name, since)
  expect(mails, "one email, however often the job runs").toHaveLength(1)
  const links = [...mails[0].matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&"))
  const cartLink = links.find((l) => l.includes("/recover-cart"))!
  const optOut = links.find((l) => l.includes("/unsubscribe"))!

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const other = await phone.newPage()
  await other.goto(cartLink)
  await other.waitForURL("**/cart")
  await expect(other.locator("main")).toContainText(name)

  await other.goto(optOut)
  await other.getByRole("button", { name: "Unsubscribe" }).click()
  await expect(other.getByRole("heading", { level: 1 })).not.toHaveText(/Unsubscribe from/)

  // A link cut short by a mail app says so, and does not blame the shop.
  await other.goto(`${new URL(cartLink).origin}/recover-cart?token=cut`)
  await expect(other.getByTestId("recover-cart")).toHaveAttribute("data-view", "invalid")
  await phone.close()
})
