import { NextResponse } from "next/server"
import { getCatalogSiteData } from "@/lib/site-data"

export const dynamic = "force-dynamic"

export async function GET() {
  const backendBase = (
    process.env.MEDUSA_BACKEND_URL ||
    process.env.NEXT_PUBLIC_MEDUSA_BACKEND_URL ||
    "http://localhost:59000"
  ).replace(/\/+$/, "")

  const backendStart = Date.now()
  let backendCheck: { ok: boolean; latency_ms: number; status?: number; error?: string }
  try {
    const res = await fetch(`${backendBase}/health`, {
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    })
    backendCheck = {
      ok: res.ok,
      latency_ms: Date.now() - backendStart,
      status: res.status,
      ...(res.ok ? {} : { error: `HTTP ${res.status}` }),
    }
  } catch (err) {
    backendCheck = {
      ok: false,
      latency_ms: Date.now() - backendStart,
      error: err instanceof Error ? err.message : "unreachable",
    }
  }

  let catalogCheck: { ok: boolean; error?: string }
  try {
    const data = getCatalogSiteData()
    catalogCheck = { ok: Array.isArray(data.categories.groups) && data.categories.groups.length > 0 }
  } catch (err) {
    catalogCheck = {
      ok: false,
      error: err instanceof Error ? err.message : "unreadable",
    }
  }

  const allOk = backendCheck.ok && catalogCheck.ok

  return NextResponse.json(
    {
      ok: allOk,
      service: "storefront",
      checks: {
        backend: backendCheck,
        catalog: catalogCheck,
      },
      timestamp: new Date().toISOString(),
    },
    {
      status: allOk ? 200 : 503,
      headers: {
        "Cache-Control": "no-store",
      },
    }
  )
}
