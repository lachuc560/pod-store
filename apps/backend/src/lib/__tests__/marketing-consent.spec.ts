import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { randomBytes } from "node:crypto"
import { createRequire } from "node:module"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { POD_MODULE } from "../../modules/pod"
import { copyableLineMetadata } from "../cart-recovery"
import { sendDueCartReminders, syncCartMarketingConsent } from "../cart-reminder"
import { signEmailLink, verifyEmailLink } from "../email-link-token"
import type { MarketingMailSettings } from "../marketing-mail"
import { applyEmailPreference, recordMarketingConsent, sendPendingWelcomeEmails } from "../newsletter"
import type { KnexQueryLike } from "../upload-attachments"

const DATABASE_URL =
  process.env.DATABASE_URL || "postgres://podstore:podstore_dev@127.0.0.1:55433/podstore"
const DAY = 24 * 60 * 60 * 1000
const HOUR = 60 * 60 * 1000
const ENV = { COOKIE_SECRET: "unit-test-secret" }

describe("signed email links", () => {
  const now = Date.parse("2026-12-15T10:00:00Z")
  const token = signEmailLink("unsubscribe", "podsub_abc123", { ttlMs: DAY, nowMs: now, env: ENV })

  it("accepts its own token and carries only an opaque id", () => {
    expect(verifyEmailLink("unsubscribe", token, { nowMs: now, env: ENV })).toEqual({
      ok: true,
      id: "podsub_abc123",
    })
    expect(token).not.toContain("@")
  })

  it("refuses changed ids, expiries, signatures, purposes and secrets", () => {
    const [v, id, exp, sig] = token.split(".")
    const bad = [
      [v, "podsub_other1", exp, sig].join("."),
      [v, id, String(Number(exp) + 1000), sig].join("."),
      [v, id, exp, (sig[0] === "a" ? "b" : "a") + sig.slice(1)].join("."),
      "",
      "v1.x",
      null,
    ]
    for (const t of bad) {
      expect(verifyEmailLink("unsubscribe", t, { nowMs: now, env: ENV })).toEqual({ ok: false, reason: "invalid" })
    }
    expect(verifyEmailLink("cart-recovery", token, { nowMs: now, env: ENV }).ok).toBe(false)
    expect(verifyEmailLink("unsubscribe", token, { nowMs: now, env: { COOKIE_SECRET: "other" } }).ok).toBe(false)
  })

  it("expires, and has no fallback secret", () => {
    expect(verifyEmailLink("unsubscribe", token, { nowMs: now + 2 * DAY, env: ENV })).toEqual({
      ok: false,
      reason: "expired",
    })
    expect(() =>
      signEmailLink("unsubscribe", "podsub_abc123", { ttlMs: DAY, env: { JWT_SECRET: "x" } })
    ).toThrow(/COOKIE_SECRET/)
    expect(verifyEmailLink("unsubscribe", token, { nowMs: now, env: {} }).ok).toBe(false)
  })
})

it("recovery copies only what the shopper chose for a line", () => {
  expect(
    copyableLineMetadata({ _template: "a@1", _config: "f", _data: { n: "x" }, _snapshot: "s", _qty_break: 1 })
  ).toEqual({ _template: "a@1", _config: "f", _data: { n: "x" } })
  expect(copyableLineMetadata({ _qty_break: 1 })).toBeUndefined()
})

/**
 * Runs against the development Postgres inside one transaction that is always rolled back, so
 * the eligibility SQL is the real one while the running shop never sees these rows.
 */
interface Client {
  query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>
  connect(): Promise<void>
  end(): Promise<void>
}
let client: Client
const db: KnexQueryLike = {
  async raw(sql, bindings = []) {
    let i = 0
    return { rows: (await client.query(sql.replace(/\?/g, () => `$${++i}`), bindings)).rows }
  },
  transaction: (cb) => cb(db),
}

const SETTINGS: MarketingMailSettings = {
  postalAddress: { text: "Example Gifts LLC, 1 Test Street", placeholder: false },
  cartReminder: { enabled: true, idleMinutes: 240, maxIdleHours: 72, perPersonDays: 7, linkValidDays: 14 },
}

type Row = Record<string, unknown> & { id: string }

/** The few generated service methods this code uses, backed by the same transaction. */
function podService() {
  const table = (name: string, prefix: string) => ({
    list: async (filter: Record<string, unknown>) => {
      const keys = Object.keys(filter)
      const res = await db.raw(
        `select * from "${name}" where ${keys.map((k) => `"${k}" = ?`).join(" and ")} and deleted_at is null`,
        keys.map((k) => filter[k])
      )
      return (res.rows || []) as Row[]
    },
    create: async (data: Record<string, unknown>) => {
      const row: Record<string, unknown> = { id: `${prefix}_${randomBytes(8).toString("hex")}`, ...data }
      const keys = Object.keys(row)
      await db.raw(
        `insert into "${name}" (${keys.map((k) => `"${k}"`).join(",")}) values (${keys.map(() => "?").join(",")})`,
        keys.map((k) => row[k])
      )
      return row
    },
    update: async ({ id, ...data }: Record<string, unknown>) => {
      const keys = Object.keys(data)
      await db.raw(`update "${name}" set ${keys.map((k) => `"${k}" = ?`).join(",")} where id = ?`, [
        ...keys.map((k) => data[k]),
        id,
      ])
    },
  })
  const subs = table("newsletter_subscriber", "podsub")
  const rem = table("pod_cart_reminder", "podrem")
  return {
    listNewsletterSubscribers: subs.list,
    createNewsletterSubscribers: subs.create,
    updateNewsletterSubscribers: subs.update,
    listPodCartReminders: rem.list,
    createPodCartReminders: rem.create,
    updatePodCartReminders: rem.update,
    listPersonalisationSnapshots: async () => [],
  }
}

describe("marketing consent and reminders (development Postgres, rolled back)", () => {
  let sent: Array<{ to: string; template: string; data: Record<string, unknown> }> = []
  let failSend = false
  let productStatus = "published"
  let email = ""
  const service = podService()
  const container = {
    resolve(key: string) {
      if (key === POD_MODULE) return service
      if (key === Modules.NOTIFICATION) {
        return {
          createNotifications: async (n: (typeof sent)[number]) => {
            if (failSend) throw new Error("connection lost")
            sent.push(n)
          },
        }
      }
      if (key === ContainerRegistrationKeys.QUERY) {
        return {
          graph: async (q: { entity: string; filters: { id: string | string[] } }) => {
            if (q.entity === "product_variant") {
              return { data: (q.filters.id as string[]).map((id) => ({ id, product: { status: productStatus } })) }
            }
            return {
              data: [
                {
                  id: q.filters.id,
                  currency_code: "usd",
                  item_subtotal: 24,
                  region: { id: "reg", currency_code: "usd", countries: [{ iso_2: "us" }] },
                  items: [
                    { id: "li", title: "Test mug", variant_id: "variant_test", quantity: 2, unit_price: 12, subtotal: 24 },
                  ],
                },
              ],
            }
          },
        }
      }
      throw new Error(`Unexpected resolve ${key}`)
    },
  } as never

  beforeAll(async () => {
    vi.stubEnv("COOKIE_SECRET", "unit-test-secret")
    const req = createRequire(__filename)
    const { Client: PgClient } = req(
      req.resolve("pg", { paths: [req.resolve("@medusajs/framework")] })
    ) as { Client: new (o: { connectionString: string }) => Client }
    client = new PgClient({ connectionString: DATABASE_URL })
    await client.connect()
  })
  afterAll(async () => {
    vi.unstubAllEnvs()
    await client.end()
  })
  beforeEach(async () => {
    sent = []
    failSend = false
    productStatus = "published"
    email = `consent-${randomBytes(6).toString("hex")}@example.com`
    await client.query("BEGIN")
    // Other people's rows are out of scope for these checks; the rollback restores them.
    await client.query(`update pod_cart_reminder set deleted_at = now() where deleted_at is null`)
    await client.query(`update newsletter_subscriber set welcome_status = 'none' where welcome_status = 'pending'`)
  })
  afterEach(async () => {
    await client.query("ROLLBACK")
  })

  async function cartWithConsent(options: { consent?: boolean } = {}): Promise<string> {
    const id = `cart_${randomBytes(12).toString("hex")}`
    await db.raw(`insert into cart (id, email, currency_code) values (?, ?, 'usd')`, [id, email])
    await db.raw(
      `insert into cart_line_item (id, cart_id, title, quantity, unit_price, raw_unit_price, variant_id)
       values (?, ?, 'Test mug', 2, 12, '{"value":"12"}'::jsonb, 'variant_test')`,
      [`cali_${randomBytes(8).toString("hex")}`, id]
    )
    const { fresh } = await syncCartMarketingConsent(container, {
      cartId: id,
      email,
      consent: options.consent !== false,
    })
    if (fresh) await recordMarketingConsent(container, { email, source: "checkout" })
    return id
  }
  const run = (ms = 5 * HOUR) =>
    sendDueCartReminders(container, { nowMs: Date.now() + ms, pg: db, settings: SETTINGS })
  const sub = async () => (await service.listNewsletterSubscribers({ email }))[0]
  const reminder = async (cartId: string) => (await service.listPodCartReminders({ cart_id: cartId }))[0]

  it("sends one reminder once the cart has been idle long enough", async () => {
    const cart = await cartWithConsent()
    expect((await run(HOUR)).sent).toBe(0)
    expect((await run()).sent).toBe(1)
    expect((await run()).sent).toBe(0)
    expect((await reminder(cart)).status).toBe("sent")
    expect(sent[0].to).toBe(email)
    const headers = sent[0].data.headers as Record<string, string>
    expect(headers["List-Unsubscribe"]).toMatch(/^<http.*\/unsubscribe\/one-click\?token=.*>$/)
    expect(headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click")
    const html = String(sent[0].data.html)
    expect(html).toContain("Test mug")
    expect(html).not.toContain(cart)
  })

  it("does not write to someone who left the box unticked or unticked it later", async () => {
    await cartWithConsent({ consent: false })
    const cart = await cartWithConsent()
    await syncCartMarketingConsent(container, { cartId: cart, email, consent: false })
    expect((await run()).sent).toBe(0)
    expect((await reminder(cart)).status).toBe("withdrawn")
  })

  it("never sends to an unsubscribed person", async () => {
    await cartWithConsent()
    await service.updateNewsletterSubscribers({ id: (await sub()).id, unsubscribed_at: new Date() })
    expect((await run()).sent).toBe(0)
  })

  it.each([
    ["a completed cart", `update cart set completed_at = now() where id = $1`],
    ["a cart linked to an order", `insert into order_cart (order_id, cart_id, id) values ('order_x', $1::text, 'ordercart_x' || $1::text)`],
    ["an empty cart", `update cart_line_item set deleted_at = now() where cart_id = $1`],
    [
      "a cart whose payment went through",
      `with p as (insert into payment_collection (id, currency_code, amount, raw_amount, status) values ('paycol_' || $1, 'usd', 1, '{"value":"1"}'::jsonb, 'authorized') returning id)
       insert into cart_payment_collection (cart_id, payment_collection_id, id) select $1, id, 'cartpay_' || $1 from p`,
    ],
  ])("never sends for %s", async (_name, sql) => {
    const cart = await cartWithConsent()
    await client.query(sql, [cart])
    expect((await run()).sent).toBe(0)
  })

  it("never sends once the person has ordered through another cart", async () => {
    await cartWithConsent()
    await db.raw(
      `insert into "order" (id, email, currency_code, created_at) values (?, ?, 'usd', now() + interval '1 minute')`,
      [`order_${randomBytes(8).toString("hex")}`, email.toUpperCase()]
    )
    expect((await run()).sent).toBe(0)
  })

  it("sends at most one per person in seven days, whatever the number of carts", async () => {
    await cartWithConsent()
    await cartWithConsent()
    expect((await run()).sent).toBe(1)
    expect((await run(6 * HOUR)).sent).toBe(0)
  })

  it("drops carts idle for too long, skips items no longer sold, and does not repeat a failed send", async () => {
    const old = await cartWithConsent()
    expect((await run(5 * DAY)).sent).toBe(0)
    expect((await reminder(old)).status).toBe("expired")

    productStatus = "draft"
    const gone = await cartWithConsent()
    expect((await run()).skipped).toBe(1)
    expect((await reminder(gone)).status).toBe("skipped")

    productStatus = "published"
    failSend = true
    const broken = await cartWithConsent()
    expect((await run()).failed).toBe(1)
    expect((await reminder(broken)).status).toBe("unknown")
    failSend = false
    expect((await run()).sent).toBe(0)
  })

  it("holds everything back in production while the postal address is a placeholder", async () => {
    const cart = await cartWithConsent()
    vi.stubEnv("NODE_ENV", "production")
    try {
      const settings = { ...SETTINGS, postalAddress: { text: "x", placeholder: true } }
      const res = await sendDueCartReminders(container, { nowMs: Date.now() + 5 * HOUR, pg: db, settings })
      expect(res.blocked).toContain("placeholder")
      const welcome = await sendPendingWelcomeEmails(container, { pg: db, settings })
      expect(welcome.blocked).toContain("placeholder")
    } finally {
      vi.stubEnv("NODE_ENV", "test")
    }
    expect(sent).toHaveLength(0)
    expect((await reminder(cart)).status).toBe("pending")
  })

  it("sends the welcome once ever, and a stranger cannot turn email back on", async () => {
    await recordMarketingConsent(container, { email, source: "storefront-footer" })
    const welcome = () => sendPendingWelcomeEmails(container, { pg: db, settings: SETTINGS })
    expect((await welcome()).sent).toBe(1)
    expect((await welcome()).sent).toBe(0)
    const token = signEmailLink("unsubscribe", (await sub()).id, { ttlMs: DAY })
    expect(await applyEmailPreference(container, { token, action: "check", source: "link" })).toMatchObject({ ok: true })
    expect((await sub()).unsubscribed_at).toBeNull()
    await applyEmailPreference(container, { token, action: "unsubscribe", source: "one-click" })
    expect((await sub()).unsubscribed_at).not.toBeNull()
    expect((await sub()).unsubscribe_source).toBe("one-click")
    // Typing the address into the form only asks its owner, once a day however often it is typed.
    await recordMarketingConsent(container, { email, source: "storefront-footer" })
    await recordMarketingConsent(container, { email, source: "checkout" })
    expect((await sub()).unsubscribed_at).not.toBeNull()
    expect((await welcome()).sent).toBe(1)
    await recordMarketingConsent(container, { email, source: "storefront-footer" })
    expect((await welcome()).sent).toBe(0)
    expect(sent).toHaveLength(2)
    expect(JSON.stringify(sent[1])).toContain("confirm=1")
    expect((await sub()).unsubscribed_at).not.toBeNull()
    // The signed link in that email is what subscribes them again.
    await applyEmailPreference(container, { token, action: "resubscribe", source: "link" })
    expect((await sub()).unsubscribed_at).toBeNull()
    expect((await welcome()).sent).toBe(0)
  })

  it("saving the same checkout form again does not undo an unsubscribe; a fresh tick does", async () => {
    const cart = await cartWithConsent()
    const token = signEmailLink("unsubscribe", (await sub()).id, { ttlMs: DAY })
    await applyEmailPreference(container, { token, action: "unsubscribe", source: "link" })
    const again = await syncCartMarketingConsent(container, { cartId: cart, email, consent: true })
    expect(again.fresh).toBe(false)
    await syncCartMarketingConsent(container, { cartId: cart, email, consent: false })
    const ticked = await syncCartMarketingConsent(container, { cartId: cart, email, consent: true })
    expect(ticked.fresh).toBe(true)
  })

  it("answers the same for an unknown subscriber as for a known one", async () => {
    const token = signEmailLink("unsubscribe", "podsub_doesnotexist", { ttlMs: DAY })
    expect(await applyEmailPreference(container, { token, action: "unsubscribe", source: "link" })).toMatchObject({ ok: true })
  })
})
