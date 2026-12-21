/**
 * Preloaded with `node --require` by scripts/test-payments.sh only. Sends this process's
 * calls to api.stripe.com to the local stand-in, so Medusa's real Stripe provider runs
 * unchanged. Refuses to load in production.
 */
const http = require("node:http")
const https = require("node:https")

if (process.env.NODE_ENV === "production") {
  throw new Error("stripe-redirect.cjs is a test helper and must not run in production.")
}
const port = Number(process.env.FAKE_PAYMENTS_PORT || 59190)
const original = https.request

https.request = function request(...args) {
  const options = args.find((a) => a && typeof a === "object" && !(a instanceof URL)) || {}
  const host = options.host || options.hostname || ""
  if (host !== "api.stripe.com") return original.apply(this, args)
  const callback = args.find((a) => typeof a === "function")
  const req = http.request(
    {
      host: "127.0.0.1",
      port,
      path: options.path,
      method: options.method,
      headers: { ...options.headers, "x-fake-stripe": "1" },
    },
    callback
  )
  // The SDK waits for a TLS handshake before it writes the body.
  req.once("socket", (socket) => {
    if (socket.connecting) socket.once("connect", () => socket.emit("secureConnect"))
    else process.nextTick(() => socket.emit("secureConnect"))
  })
  return req
}
