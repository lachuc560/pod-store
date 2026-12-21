#!/usr/bin/env node
/**
 * Live integration tests for T12-fixes Items 1, 2, 10 (and live checks for 3, 8, 9):
 * - Item 1: Signed-in checkout attaches customer_id; customer B with guest order email sees 0 orders; customer A sees only their own.
 * - Item 2: Signed-in customer B cannot read, modify, or delete customer A's address, wishlist, or profile.
 * - Item 10: Password reset token lifetime matches email wording (15m), rejects wrong email, rejects admin actor_type, rejects expired token, succeeds once, and rejects replay.
 * - Item 8 & 9: Session cookie flags (HttpOnly, SameSite=Lax, Path=/, Max-Age<=86400) and CSRF Origin refusal.
 */
import assert from "node:assert/strict"
import { createHmac, randomBytes } from "node:crypto"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)))
const SF = "http://localhost:58000"
const BE = "http://localhost:59000"
const MAIL_DIR = join(ROOT, "logs/mail")

function readEnvVal(filePath, key) {
  const lines = readFileSync(filePath, "utf8").split(/\r?\n/)
  for (const l of lines) {
    const t = l.trim()
    if (!t || t.startsWith("#")) continue
    const idx = t.indexOf("=")
    if (idx > 0 && t.slice(0, idx).trim() === key) {
      return t.slice(idx + 1).trim().replace(/^['"]|['"]$/g, "")
    }
  }
  return ""
}

const PK = readEnvVal(join(ROOT, "apps/storefront/.env.local"), "NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY")
const JWT_SECRET = readEnvVal(join(ROOT, "apps/backend/.env"), "JWT_SECRET")

function extractCookieValue(setCookieHeaders, name) {
  for (const h of setCookieHeaders) {
    const m = h.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`))
    if (m) return decodeURIComponent(m[1])
  }
  return ""
}

function getSetCookies(res) {
  if (typeof res.headers.getSetCookie === "function") {
    return res.headers.getSetCookie()
  }
  const single = res.headers.get("set-cookie")
  return single ? [single] : []
}

async function registerCustomer(email, password, firstName) {
  const res = await fetch(`${SF}/api/account/register`, {
    method: "POST",
    headers: {
      Origin: SF,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      email,
      password,
      first_name: firstName,
      last_name: "Tester",
    }),
  })
  const body = await res.json()
  assert.equal(res.status, 201, `register ${email} failed: ${JSON.stringify(body)}`)
  const setCookies = getSetCookies(res)
  const token = extractCookieValue(setCookies, "pod_customer_token")
  assert.ok(token, "register must set pod_customer_token cookie")
  return { customer: body.customer, token, setCookies }
}

async function main() {
  const suffix = randomBytes(4).toString("hex")
  const emailA = `t12-a-${suffix}@example.test`
  const emailB = `t12-b-${suffix}@example.test`
  const passA = "InitialPass123!"
  const passA2 = "UpdatedPass456!"
  const passB = "OtherPass789!"

  console.log("1. Testing CSRF guard refusal (Item 8) and Session Cookie attributes (Item 9)...")
  const badOriginRes = await fetch(`${SF}/api/account/register`, {
    method: "POST",
    headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
    body: JSON.stringify({ email: emailA, password: passA }),
  })
  assert.equal(badOriginRes.status, 403, "cross-origin POST must be refused with 403")

  const custA = await registerCustomer(emailA, passA, "Alice")
  const custB = await registerCustomer(emailB, passB, "Bob")

  const sessionCookieLine = custA.setCookies.find((c) => c.startsWith("pod_customer_token=")) || ""
  assert.match(sessionCookieLine, /HttpOnly/i)
  assert.match(sessionCookieLine, /SameSite=Lax/i)
  assert.match(sessionCookieLine, /Path=\//i)
  const maxAgeMatch = sessionCookieLine.match(/Max-Age=(\d+)/i)
  assert.ok(maxAgeMatch && Number(maxAgeMatch[1]) <= 86400, `Max-Age too long: ${sessionCookieLine}`)
  console.log("PASS  Item 8 & 9 live CSRF and session cookie checks")

  console.log("2. Testing customer ownership isolation for addresses, wishlist, and profile (Item 2)...")
  const addAddrRes = await fetch(`${SF}/api/account/addresses`, {
    method: "POST",
    headers: {
      Origin: SF,
      "Content-Type": "application/json",
      Cookie: `pod_customer_token=${encodeURIComponent(custA.token)}`,
    },
    body: JSON.stringify({
      first_name: "Alice",
      last_name: "Tester",
      address_1: "100 Main St",
      city: "Austin",
      province: "US-TX",
      postal_code: "78701",
      country_code: "us",
    }),
  })
  const addAddrBody = await addAddrRes.json()
  assert.equal(addAddrRes.status, 201, `add address failed: ${JSON.stringify(addAddrBody)}`)
  const addrAId = addAddrBody.customer.addresses[0]?.id
  assert.ok(addrAId, "Customer A address ID missing")

  const wishRes = await fetch(`${SF}/api/account/wishlist`, {
    method: "PUT",
    headers: {
      Origin: SF,
      "Content-Type": "application/json",
      Cookie: `pod_customer_token=${encodeURIComponent(custA.token)}`,
    },
    body: JSON.stringify({ ids: ["prod_secret_a"], mode: "replace" }),
  })
  assert.equal(wishRes.status, 200)

  // Customer B tries to read A's profile/wishlist via /api/account/me & /api/account/wishlist
  const bMeRes = await fetch(`${SF}/api/account/me`, {
    headers: { Cookie: `pod_customer_token=${encodeURIComponent(custB.token)}` },
  })
  const bMe = await bMeRes.json()
  assert.equal(bMe.customer.id, custB.customer.id)
  assert.notEqual(bMe.customer.id, custA.customer.id)
  assert.deepEqual(bMe.customer.wishlist_ids, [])
  assert.deepEqual(bMe.customer.addresses, [])

  // Customer B tries direct backend GET, POST (update), and DELETE on Customer A's address
  for (const method of ["GET", "POST", "DELETE"]) {
    const r = await fetch(`${BE}/store/customers/me/addresses/${encodeURIComponent(addrAId)}`, {
      method,
      headers: {
        "x-publishable-api-key": PK,
        Authorization: `Bearer ${custB.token}`,
        ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
      },
      ...(method === "POST" ? { body: JSON.stringify({ city: "Hacked" }) } : {}),
    })
    assert.ok(
      r.status === 404 || r.status === 403 || r.status === 400,
      `Expected backend to refuse Customer B ${method} on A's address, got HTTP ${r.status}`
    )
  }

  // Customer B tries storefront BFF DELETE on Customer A's address
  const bDelBff = await fetch(`${SF}/api/account/addresses/${encodeURIComponent(addrAId)}`, {
    method: "DELETE",
    headers: {
      Origin: SF,
      Cookie: `pod_customer_token=${encodeURIComponent(custB.token)}`,
    },
  })
  assert.equal(bDelBff.status, 404, "Storefront BFF must refuse Customer B deleting A's address")

  // Verify Customer A's address is still intact
  const aMeAfter = await (
    await fetch(`${SF}/api/account/me`, {
      headers: { Cookie: `pod_customer_token=${encodeURIComponent(custA.token)}` },
    })
  ).json()
  assert.equal(aMeAfter.customer.addresses.length, 1)
  assert.equal(aMeAfter.customer.addresses[0].city, "Austin")
  console.log("PASS  Item 2 live customer address/wishlist/profile isolation checks")

  console.log("3. Testing password reset lifecycle (Item 10)...")
  const mailBefore = new Set(readdirSync(MAIL_DIR))
  const forgotRes = await fetch(`${SF}/api/account/forgot-password`, {
    method: "POST",
    headers: { Origin: SF, "Content-Type": "application/json" },
    body: JSON.stringify({ email: emailA }),
  })
  assert.equal(forgotRes.status, 200)

  // Wait up to 5s for the async event subscriber to write the reset email to logs/mail/
  let resetEmailHtml = ""
  for (let i = 0; i < 25; i += 1) {
    const files = readdirSync(MAIL_DIR)
      .filter((f) => f.endsWith(".html") && !mailBefore.has(f))
      .map((f) => ({ f, mtime: statSync(join(MAIL_DIR, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)
    for (const item of files) {
      const content = readFileSync(join(MAIL_DIR, item.f), "utf8")
      if (content.includes(emailA) && content.includes("/account/reset-password?token=")) {
        resetEmailHtml = content
        break
      }
    }
    if (resetEmailHtml) break
    await new Promise((r) => setTimeout(r, 200))
  }
  assert.ok(resetEmailHtml, "Password reset email was not written to logs/mail/")

  const tokMatch = resetEmailHtml.match(/reset-password\?token=([^&"<\s]+)/)
  assert.ok(tokMatch, "Reset token not found in reset email HTML")
  const resetToken = decodeURIComponent(tokMatch[1])

  // Check JWT exp - iat matches email wording ("15 minutes")
  const jwtPayload = JSON.parse(Buffer.from(resetToken.split(".")[1], "base64url").toString("utf8"))
  const ttlSec = jwtPayload.exp - jwtPayload.iat
  assert.equal(ttlSec, 900, `Expected 900s reset token TTL, got ${ttlSec}`)
  assert.ok(resetEmailHtml.includes("15 minutes"), "Email wording must match 15 minutes TTL")

  // 3a. Wrong email rejected (A's token with B's email)
  const wrongEmailRes = await fetch(`${SF}/api/account/reset-password`, {
    method: "POST",
    headers: { Origin: SF, "Content-Type": "application/json" },
    body: JSON.stringify({ token: resetToken, email: emailB, password: passA2 }),
  })
  assert.equal(wrongEmailRes.status, 400, "Reset token for A must NOT reset B")

  // 3b. Customer token cannot reset an admin user
  const adminResetAttempt = await fetch(`${BE}/auth/user/emailpass/update`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${resetToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ password: passA2 }),
  })
  assert.equal(adminResetAttempt.status, 401, "Customer reset token must NOT reset admin")

  // 3c. Expired token rejected
  const expHeader = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url")
  const expPayload = Buffer.from(
    JSON.stringify({
      entity_id: emailA,
      provider: "emailpass",
      actor_type: "customer",
      purpose: "reset",
      jti: "expired_jti_1",
      iat: Math.floor(Date.now() / 1000) - 3600,
      exp: Math.floor(Date.now() / 1000) - 60,
    })
  ).toString("base64url")
  const expSig = createHmac("sha256", JWT_SECRET)
    .update(`${expHeader}.${expPayload}`)
    .digest("base64url")
  const expiredToken = `${expHeader}.${expPayload}.${expSig}`
  const expiredRes = await fetch(`${SF}/api/account/reset-password`, {
    method: "POST",
    headers: { Origin: SF, "Content-Type": "application/json" },
    body: JSON.stringify({ token: expiredToken, email: emailA, password: passA2 }),
  })
  assert.equal(expiredRes.status, 400, "Expired reset token must be rejected")

  // 3d. Valid reset succeeds once
  const validResetRes = await fetch(`${SF}/api/account/reset-password`, {
    method: "POST",
    headers: { Origin: SF, "Content-Type": "application/json" },
    body: JSON.stringify({ token: resetToken, email: emailA, password: passA2 }),
  })
  assert.equal(validResetRes.status, 200, "Valid password reset must succeed")

  // 3e. Replay of used token is refused
  const replayResetRes = await fetch(`${SF}/api/account/reset-password`, {
    method: "POST",
    headers: { Origin: SF, "Content-Type": "application/json" },
    body: JSON.stringify({ token: resetToken, email: emailA, password: "ThirdPassword999!" }),
  })
  assert.equal(replayResetRes.status, 400, "Used reset token replay must be refused")

  // 3f. Login with new password succeeds
  const loginNewRes = await fetch(`${SF}/api/account/login`, {
    method: "POST",
    headers: { Origin: SF, "Content-Type": "application/json" },
    body: JSON.stringify({ email: emailA, password: passA2 }),
  })
  assert.equal(loginNewRes.status, 200, "Login with newly reset password must succeed")
  const freshTokenA = extractCookieValue(getSetCookies(loginNewRes), "pod_customer_token")
  console.log("PASS  Item 10 live password reset lifecycle checks")

  console.log("4. Testing signed-in checkout attaches customer_id and guest email never leaks to Customer B (Item 1)...")
  // Find a non-personalised variant from live search
  const searchJson = await (await fetch(`${SF}/api/search?q=&limit=100`)).json()
  let variantId = ""
  const preferredHits = [
    ...(searchJson.hits || []).filter((h) => ["hoodie", "sweatshirt", "poster"].includes(h.product_type)),
    ...(searchJson.hits || []),
  ]
  for (const hit of preferredHits) {
    const prodJson = await (
      await fetch(`${BE}/store/pod/products/${encodeURIComponent(hit.handle)}`, {
        headers: { "x-publishable-api-key": PK },
      })
    ).json()
    const rawStr = JSON.stringify(prodJson.template || {})
    if (rawStr.includes('"fields":[{')) continue
    const avail = (prodJson.product?.variants || []).find((v) => v.available) || prodJson.product?.variants?.[0]
    if (avail?.id) {
      variantId = avail.id
      break
    }
  }
  assert.ok(variantId, "Need a valid non-personalised variant for checkout ownership test")

  async function placeOrder(email, customerToken) {
    const cookieJar = []
    if (customerToken) cookieJar.push(`pod_customer_token=${encodeURIComponent(customerToken)}`)
    const cookieHeader = () => cookieJar.join("; ")

    const addRes = await fetch(`${SF}/api/cart/items`, {
      method: "POST",
      headers: { Origin: SF, "Content-Type": "application/json", ...(cookieJar.length ? { Cookie: cookieHeader() } : {}) },
      body: JSON.stringify({ variant_id: variantId, quantity: 1 }),
    })
    const addBody = await addRes.text()
    assert.equal(addRes.status, 200, `cart add failed: ${addRes.status} ${addBody}`)
    const cartId = extractCookieValue(getSetCookies(addRes), "pod_cart_id")
    assert.ok(cartId, "pod_cart_id cookie missing")
    cookieJar.push(`pod_cart_id=${encodeURIComponent(cartId)}`)

    const addrRes = await fetch(`${SF}/api/checkout/contact-address`, {
      method: "POST",
      headers: { Origin: SF, "Content-Type": "application/json", Cookie: cookieHeader() },
      body: JSON.stringify({
        email,
        shipping_address: {
          first_name: "Order",
          last_name: "Owner",
          address_1: "123 Main St",
          city: "Austin",
          province: "US-TX",
          postal_code: "78701",
          country_code: "us",
        },
      }),
    })
    assert.equal(addrRes.status, 200, `contact-address failed: ${addrRes.status}`)

    const sessRes = await fetch(`${SF}/api/checkout/session`, {
      headers: { Cookie: cookieHeader() },
    })
    const sessJson = await sessRes.json()
    const optId = sessJson.checkout?.shipping_options?.[0]?.id
    assert.ok(optId, "No shipping option in checkout session")

    const shipRes = await fetch(`${SF}/api/checkout/shipping`, {
      method: "POST",
      headers: { Origin: SF, "Content-Type": "application/json", Cookie: cookieHeader() },
      body: JSON.stringify({ option_id: optId }),
    })
    assert.equal(shipRes.status, 200)

    const compRes = await fetch(`${SF}/api/checkout/complete`, {
      method: "POST",
      headers: {
        Origin: SF,
        "Content-Type": "application/json",
        "Idempotency-Key": `t12-integ-${randomBytes(6).toString("hex")}`,
        Cookie: cookieHeader(),
      },
      body: JSON.stringify({ provider_id: "pp_manual-test_dev" }),
    })
    const compJson = await compRes.json()
    assert.equal(compRes.status, 200, `checkout complete failed: ${JSON.stringify(compJson)}`)
    return compJson.order.order_id
  }

  // Place a GUEST order using Customer B's email (no customer cookie!)
  const guestOrderId = await placeOrder(emailB, null)
  // Place a SIGNED-IN order as Customer A
  const signedInOrderIdA = await placeOrder(emailA, freshTokenA)

  // Customer B's order history MUST be empty (guest order matching B's email MUST NOT appear!)
  const ordersB = await (
    await fetch(`${SF}/api/account/orders`, {
      headers: { Cookie: `pod_customer_token=${encodeURIComponent(custB.token)}` },
    })
  ).json()
  assert.equal(ordersB.orders.length, 0, `Customer B saw guest/other orders: ${JSON.stringify(ordersB)}`)

  // Customer A's order history MUST contain ONLY Customer A's signed-in order!
  const ordersA = await (
    await fetch(`${SF}/api/account/orders`, {
      headers: { Cookie: `pod_customer_token=${encodeURIComponent(freshTokenA)}` },
    })
  ).json()
  assert.equal(ordersA.orders.length, 1, `Customer A expected 1 order, got ${ordersA.orders.length}`)
  assert.equal(ordersA.orders[0].id, signedInOrderIdA)
  assert.notEqual(ordersA.orders[0].id, guestOrderId)
  console.log("PASS  Item 1 live order ownership & signed-in checkout checks")

  console.log("\nALL LIVE T12 SECURITY INTEGRATION TESTS PASSED")
}

main().catch((err) => {
  console.error("FAIL ", err)
  process.exit(1)
})
