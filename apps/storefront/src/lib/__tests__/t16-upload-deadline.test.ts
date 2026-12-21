import { afterEach, describe, expect, it } from "vitest"
import { POST as uploadsPost } from "@/app/api/uploads/route"
import { storefrontUploadLimiter } from "@/lib/upload-limiter"

describe("T16 N26: storefront upload deadline, client disconnect, and guaranteed slot release", () => {
  const prevDeadline = process.env.STOREFRONT_UPLOAD_DEADLINE_MS

  afterEach(() => {
    if (prevDeadline === undefined) delete process.env.STOREFRONT_UPLOAD_DEADLINE_MS
    else process.env.STOREFRONT_UPLOAD_DEADLINE_MS = prevDeadline
    storefrontUploadLimiter.reset()
    storefrontUploadLimiter.configure({ maxConcurrency: 4, maxPerAddress: 15, windowMs: 60_000 })
  })

  it("aborts a stalled upload at the deadline and frees the concurrency slot in finally", async () => {
    process.env.STOREFRONT_UPLOAD_DEADLINE_MS = "100"
    storefrontUploadLimiter.reset()
    storefrontUploadLimiter.configure({ maxConcurrency: 1, maxPerAddress: 10, windowMs: 60_000 })

    const origFetch = globalThis.fetch
    let observedAbort = false

    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      return await new Promise<Response>((_resolve, reject) => {
        const sig = init?.signal
        if (sig?.aborted) {
          observedAbort = true
          reject(new DOMException("Aborted", "AbortError"))
          return
        }
        sig?.addEventListener(
          "abort",
          () => {
            observedAbort = true
            reject(new DOMException("Aborted", "AbortError"))
          },
          { once: true }
        )
      })
    }) as typeof fetch

    try {
      // Stalled incoming body stream that never closes
      const stalledBody = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(64))
        },
      })

      const req = new Request("http://localhost:58000/api/uploads", {
        method: "POST",
        headers: {
          origin: "http://localhost:58000",
          "content-type": "multipart/form-data; boundary=---n26stall",
          "x-forwarded-for": "198.51.100.77",
        },
        body: stalledBody,
        duplex: "half",
      } as RequestInit)

      const res = await Promise.race([
        uploadsPost(req),
        new Promise<never>((_resolve, reject) =>
          setTimeout(() => reject(new Error("stalled upload did not hit deadline within 500ms")), 500)
        ),
      ])

      expect(observedAbort).toBe(true)
      expect(res.status).toBe(408)
      // Slot MUST be free after the deadline so another upload can proceed immediately
      expect(storefrontUploadLimiter.getStats().inFlight).toBe(0)

      // Verify a subsequent slot acquisition succeeds immediately
      const nextSlot = storefrontUploadLimiter.tryAcquire("198.51.100.78")
      expect(nextSlot.ok).toBe(true)
      if (nextSlot.ok) nextSlot.release()
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it("aborts upstream and frees the slot when the client disconnects", async () => {
    process.env.STOREFRONT_UPLOAD_DEADLINE_MS = "10000"
    storefrontUploadLimiter.reset()
    storefrontUploadLimiter.configure({ maxConcurrency: 1, maxPerAddress: 10, windowMs: 60_000 })

    const origFetch = globalThis.fetch
    let upstreamAborted = false

    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => {
            upstreamAborted = true
            reject(new DOMException("Aborted", "AbortError"))
          },
          { once: true }
        )
      })
    }) as typeof fetch

    try {
      const clientAbort = new AbortController()
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(32))
        },
      })

      const req = new Request("http://localhost:58000/api/uploads", {
        method: "POST",
        headers: {
          origin: "http://localhost:58000",
          "content-type": "multipart/form-data; boundary=---n26disc",
          "x-forwarded-for": "198.51.100.79",
        },
        body,
        signal: clientAbort.signal,
        duplex: "half",
      } as RequestInit)

      const pending = uploadsPost(req)
      setTimeout(() => clientAbort.abort(), 30)

      const res = await Promise.race([
        pending,
        new Promise<never>((_resolve, reject) =>
          setTimeout(() => reject(new Error("client disconnect did not abort upload")), 500)
        ),
      ])

      expect(upstreamAborted).toBe(true)
      expect(res.status).toBeGreaterThanOrEqual(400)
      expect(storefrontUploadLimiter.getStats().inFlight).toBe(0)
    } finally {
      globalThis.fetch = origFetch
    }
  })
})
