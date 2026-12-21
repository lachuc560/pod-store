import { randomBytes } from "node:crypto"
import { MAX_UPLOAD_BYTES } from "@pod-store/personalizer"
import { cookies } from "next/headers"
import { NextResponse } from "next/server"
import {
  buildBffAuthHeaders,
  guardMutatingRequest,
  resolveStorefrontShopperIp,
} from "@/lib/api-guard"
import {
  buildSessionCookieOptions,
  isValidOwnerToken,
  UPLOAD_OWNER_COOKIE,
  UPLOAD_OWNER_HEADER,
} from "@/lib/cookie-options"
import { getBackendUrl, getPublishableKey } from "@/lib/search"
import {
  createBoundedPassThroughStream,
  storefrontUploadLimiter,
} from "@/lib/upload-limiter"

export const MAX_PROXY_REQUEST_BYTES = MAX_UPLOAD_BYTES + 1024 * 1024 // 20 MB file + 1 MB multipart overhead
export const DEFAULT_UPLOAD_DEADLINE_MS = 30_000

function resolveUploadDeadlineMs(): number {
  const raw = process.env.STOREFRONT_UPLOAD_DEADLINE_MS?.trim()
  if (!raw) return DEFAULT_UPLOAD_DEADLINE_MS
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_UPLOAD_DEADLINE_MS
}

async function readExistingOwnerCookieSafe(): Promise<string> {
  try {
    const store = await cookies()
    return store.get(UPLOAD_OWNER_COOKIE)?.value?.trim() || ""
  } catch {
    return ""
  }
}

export async function POST(request: Request) {
  const blocked = guardMutatingRequest(request, { expectedContentType: "multipart" })
  if (blocked) {
    await request.body?.cancel().catch(() => {})
    return blocked
  }

  // Validate Content-Type includes multipart boundary before touching body
  const contentType = (request.headers.get("content-type") || "").trim()
  if (!/boundary=/i.test(contentType)) {
    await request.body?.cancel().catch(() => {})
    return NextResponse.json(
      { error: "Invalid multipart upload." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    )
  }

  // Reject oversized Content-Length BEFORE acquiring slots or reading body
  const rawLen = request.headers.get("content-length")
  const declaredLen = rawLen ? Number(rawLen) : Number.NaN
  if (Number.isFinite(declaredLen) && declaredLen > MAX_PROXY_REQUEST_BYTES) {
    await request.body?.cancel().catch(() => {})
    return NextResponse.json(
      { error: "Upload exceeds the 20 MB limit." },
      { status: 413, headers: { "Cache-Control": "no-store" } }
    )
  }

  if (!request.body) {
    return NextResponse.json(
      { error: "No image file provided." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    )
  }

  // N19: Enforce per-address rate limit AND small global concurrency ceiling BEFORE reading body
  const shopperIp = resolveStorefrontShopperIp(request) || "local"
  const slot = storefrontUploadLimiter.tryAcquire(shopperIp)
  if (!slot.ok) {
    await request.body.cancel().catch(() => {})
    const msg =
      slot.reason === "concurrency_limit"
        ? "Too many uploads in progress. Please try again in a moment."
        : "Too many photo uploads from this address. Please wait a minute and try again."
    return NextResponse.json(
      { error: msg },
      {
        status: 429,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": String(slot.retryAfterSec),
        },
      }
    )
  }

  let deadlineTimer: ReturnType<typeof setTimeout> | null = null
  const abortController = new AbortController()
  let exceededLimit = false
  let timedOut = false
  let clientAborted = false

  const onClientAbort = () => {
    clientAborted = true
    abortController.abort()
  }

  if (request.signal) {
    if (request.signal.aborted) {
      clientAborted = true
      abortController.abort()
    } else {
      request.signal.addEventListener("abort", onClientAbort, { once: true })
    }
  }

  try {
    if (clientAborted) {
      await request.body.cancel().catch(() => {})
      return NextResponse.json(
        { error: "Upload canceled." },
        { status: 499, headers: { "Cache-Control": "no-store" } }
      )
    }

    const deadlineMs = resolveUploadDeadlineMs()
    deadlineTimer = setTimeout(() => {
      timedOut = true
      abortController.abort()
    }, deadlineMs)

    const existingOwner = await readExistingOwnerCookieSafe()
    const ownerToken = isValidOwnerToken(existingOwner)
      ? existingOwner
      : randomBytes(32).toString("hex")
    const issuedNewOwner = ownerToken !== existingOwner

    const headers: Record<string, string> = {
      ...buildBffAuthHeaders(request),
      "content-type": contentType,
      [UPLOAD_OWNER_HEADER]: ownerToken,
    }
    if (Number.isFinite(declaredLen) && declaredLen > 0) {
      headers["content-length"] = String(Math.floor(declaredLen))
    }
    const pk = getPublishableKey()
    if (pk) headers["x-publishable-api-key"] = pk

    // N19 + N26: Stream multipart body directly to backend with byte cap, 30s deadline, and disconnect propagation
    const boundedStream = createBoundedPassThroughStream(
      request.body,
      MAX_PROXY_REQUEST_BYTES,
      () => {
        exceededLimit = true
        abortController.abort()
      },
      abortController.signal
    )

    let res: Response
    try {
      res = await fetch(`${getBackendUrl()}/store/pod/uploads`, {
        method: "POST",
        headers,
        body: boundedStream,
        duplex: "half",
        signal: abortController.signal,
        cache: "no-store",
      } as RequestInit)
    } catch {
      if (exceededLimit) {
        return NextResponse.json(
          { error: "Upload exceeds the 20 MB limit." },
          { status: 413, headers: { "Cache-Control": "no-store" } }
        )
      }
      if (timedOut) {
        return NextResponse.json(
          { error: "Upload timed out. Please try again." },
          { status: 408, headers: { "Cache-Control": "no-store" } }
        )
      }
      if (clientAborted) {
        return NextResponse.json(
          { error: "Upload canceled." },
          { status: 499, headers: { "Cache-Control": "no-store" } }
        )
      }
      return NextResponse.json(
        { error: "Upload service unavailable." },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      )
    }

    if (exceededLimit) {
      return NextResponse.json(
        { error: "Upload exceeds the 20 MB limit." },
        { status: 413, headers: { "Cache-Control": "no-store" } }
      )
    }
    if (timedOut) {
      return NextResponse.json(
        { error: "Upload timed out. Please try again." },
        { status: 408, headers: { "Cache-Control": "no-store" } }
      )
    }
    if (clientAborted) {
      return NextResponse.json(
        { error: "Upload canceled." },
        { status: 499, headers: { "Cache-Control": "no-store" } }
      )
    }

    const payload = (await res.json().catch(() => ({}))) as {
      id?: string
      purpose?: string
      width?: number
      height?: number
      mime_type?: string
      error?: string
    }
    if (timedOut) {
      return NextResponse.json(
        { error: "Upload timed out. Please try again." },
        { status: 408, headers: { "Cache-Control": "no-store" } }
      )
    }
    if (!res.ok || !payload.id) {
      return NextResponse.json(
        { error: payload.error || "Photo upload failed." },
        {
          status: res.status >= 400 && res.status < 500 ? res.status : 502,
          headers: { "Cache-Control": "no-store" },
        }
      )
    }

    const out = NextResponse.json(
      {
        id: payload.id,
        purpose: payload.purpose ?? "personalisation",
        url: `/api/uploads/${encodeURIComponent(payload.id)}`,
        width: payload.width ?? 0,
        height: payload.height ?? 0,
        mime_type: payload.mime_type ?? "image/jpeg",
      },
      { status: 201, headers: { "Cache-Control": "no-store" } }
    )
    if (issuedNewOwner) {
      out.cookies.set(UPLOAD_OWNER_COOKIE, ownerToken, buildSessionCookieOptions(request))
    }
    return out
  } finally {
    if (deadlineTimer !== null) {
      clearTimeout(deadlineTimer)
    }
    request.signal?.removeEventListener("abort", onClientAbort)
    slot.release()
  }
}
