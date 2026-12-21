import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { POST as uploadsPost } from "@/app/api/uploads/route"
import { storefrontUploadLimiter } from "@/lib/upload-limiter"

describe("N19: storefront upload rate limit, concurrency ceiling, and streaming proxy", () => {
  afterEach(() => {
    storefrontUploadLimiter.reset()
    storefrontUploadLimiter.configure({ maxConcurrency: 4, maxPerAddress: 15, windowMs: 60_000 })
  })

  it("streams body directly to backend instead of buffering or building FormData in memory", () => {
    const routeSrc = readFileSync(
      resolve(__dirname, "../../app/api/uploads/route.ts"),
      "utf8"
    )
    expect(routeSrc).not.toContain("readBoundedRequestBytes")
    expect(routeSrc).not.toMatch(/new\s+FormData\s*\(/)
    expect(routeSrc).not.toMatch(/\.formData\s*\(/)
    expect(routeSrc).toContain("createBoundedPassThroughStream")
    expect(routeSrc).toContain('duplex: "half"')
  })

  it("30 parallel uploads receive 429 beyond the concurrency ceiling before body is read and memory stays flat", async () => {
    storefrontUploadLimiter.reset()
    storefrontUploadLimiter.configure({ maxConcurrency: 4, maxPerAddress: 50, windowMs: 60_000 })

    const origFetch = globalThis.fetch
    const chunkSize = 256 * 1024 // 256 KB per chunk * 16 = 4 MB per upload (120 MB total if buffered)
    const chunksPerUpload = 16
    const sharedChunk = new Uint8Array(chunkSize)
    const bytesReadPerReq: number[] = Array(30).fill(0)

    let peakHeapUsed = process.memoryUsage().heapUsed
    let peakRss = process.memoryUsage().rss
    const baselineHeap = process.memoryUsage().heapUsed
    const baselineRss = process.memoryUsage().rss

    const sampleMem = () => {
      const m = process.memoryUsage()
      if (m.heapUsed > peakHeapUsed) peakHeapUsed = m.heapUsed
      if (m.rss > peakRss) peakRss = m.rss
    }

    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const stream = init?.body as ReadableStream<Uint8Array> | null
      let streamedBytes = 0
      if (stream && typeof stream.getReader === "function") {
        const reader = stream.getReader()
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          if (value) streamedBytes += value.byteLength
          // Yield briefly so all 30 parallel callers overlap at the concurrency gate
          await new Promise((r) => setTimeout(r, 4))
          sampleMem()
        }
      }
      return new Response(
        JSON.stringify({
          id: `podupl_stream_${streamedBytes}`,
          purpose: "personalisation",
          width: 1200,
          height: 1200,
          mime_type: "image/jpeg",
        }),
        { status: 201, headers: { "Content-Type": "application/json" } }
      )
    }) as typeof fetch

    try {
      const requests = Array.from({ length: 30 }, (_, idx) => {
        let sent = 0
        const bodyStream = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (sent < chunksPerUpload) {
              sent += 1
              bytesReadPerReq[idx] += sharedChunk.byteLength
              controller.enqueue(sharedChunk)
            } else {
              controller.close()
            }
          },
        })
        return new Request("http://localhost:58000/api/uploads", {
          method: "POST",
          headers: {
            origin: "http://localhost:58000",
            "content-type": "multipart/form-data; boundary=---n19",
            "x-forwarded-for": `198.51.100.${(idx % 20) + 1}`,
          },
          body: bodyStream,
          duplex: "half",
        } as RequestInit)
      })

      const responses = await Promise.all(requests.map((r) => uploadsPost(r)))
      sampleMem()

      const status201 = responses.filter((r) => r.status === 201).length
      const status429 = responses.filter((r) => r.status === 429).length

      expect(status201).toBe(4)
      expect(status429).toBe(26)

      // Every 429-rejected request was stopped BEFORE pulling more than 0-1 initial stream chunks (never buffered full 4 MB)
      let rejectedZeroFullRead = 0
      responses.forEach((res, idx) => {
        if (res.status === 429) {
          expect(res.headers.get("retry-after")).toBeTruthy()
          expect(bytesReadPerReq[idx]).toBeLessThanOrEqual(chunkSize)
          rejectedZeroFullRead += 1
        }
      })
      expect(rejectedZeroFullRead).toBe(26)

      // Concurrency slots cleanly released after completion
      expect(storefrontUploadLimiter.getStats().inFlight).toBe(0)

      // Memory stayed flat: peak heap growth well under 40 MB (vs 120 MB+ if buffered)
      const heapDeltaMb = (peakHeapUsed - baselineHeap) / (1024 * 1024)
      const rssDeltaMb = (peakRss - baselineRss) / (1024 * 1024)
      console.log(
        `[N19] 30 parallel 4MB uploads: 201=${status201}, 429=${status429}, heapDelta=${heapDeltaMb.toFixed(2)}MB, peakHeap=${(peakHeapUsed / 1024 / 1024).toFixed(2)}MB, rssDelta=${rssDeltaMb.toFixed(2)}MB, peakRss=${(peakRss / 1024 / 1024).toFixed(2)}MB`
      )
      expect(heapDeltaMb).toBeLessThan(40)
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it("enforces per-address rate limit before reading request body", async () => {
    storefrontUploadLimiter.reset()
    storefrontUploadLimiter.configure({ maxConcurrency: 10, maxPerAddress: 3, windowMs: 60_000 })

    const origFetch = globalThis.fetch
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const stream = init?.body as ReadableStream<Uint8Array> | null
      if (stream && typeof stream.getReader === "function") {
        const reader = stream.getReader()
        while (true) {
          const { done } = await reader.read()
          if (done) break
        }
      }
      return new Response(
        JSON.stringify({ id: "podupl_ok", purpose: "personalisation", width: 800, height: 800 }),
        { status: 201, headers: { "Content-Type": "application/json" } }
      )
    }) as typeof fetch

    try {
      const statuses: number[] = []
      for (let i = 0; i < 5; i += 1) {
        const req = new Request("http://localhost:58000/api/uploads", {
          method: "POST",
          headers: {
            origin: "http://localhost:58000",
            "content-type": "multipart/form-data; boundary=---n19addr",
            "x-forwarded-for": "203.0.113.88",
          },
          body: new ReadableStream({
            start(c) {
              c.enqueue(new Uint8Array(64))
              c.close()
            },
          }),
          duplex: "half",
        } as RequestInit)
        const res = await uploadsPost(req)
        statuses.push(res.status)
      }
      expect(statuses).toEqual([201, 201, 201, 429, 429])
    } finally {
      globalThis.fetch = origFetch
    }
  })
})
