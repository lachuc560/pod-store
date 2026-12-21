import { timingSafeEqual } from "node:crypto"
import { revalidateTag } from "next/cache"
import { type NextRequest, NextResponse } from "next/server"
import {
  guardMutatingRequest,
  readBoundedJsonBody,
} from "@/lib/api-guard"
import { REVALIDATE_SCHEMA } from "@/lib/api-schemas"

function secretsMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8")
  const b = Buffer.from(expected, "utf8")
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

export async function POST(req: NextRequest) {
  const blocked = guardMutatingRequest(req, { expectedContentType: "json" })
  if (blocked) return blocked

  const expectedSecret = process.env.REVALIDATE_SECRET?.trim()
  if (!expectedSecret) {
    return NextResponse.json(
      { error: "Revalidation secret is not configured." },
      { status: 503 }
    )
  }

  const providedSecret = (req.headers.get("x-revalidate-secret") || "").trim()
  if (!providedSecret || !secretsMatch(providedSecret, expectedSecret)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 })
  }

  const parsed = await readBoundedJsonBody<{ tags?: unknown }>(req, { schema: REVALIDATE_SCHEMA })
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status })
  }
  const body = parsed.data

  const tags = Array.isArray(body.tags)
    ? body.tags
        .filter((t): t is string => typeof t === "string")
        .map((t) => t.trim())
        .filter((t) => t.length > 0 && t.length <= 120)
    : []

  if (tags.length === 0) {
    return NextResponse.json({ error: "At least one cache tag is required." }, { status: 400 })
  }

  const uniqueTags = [...new Set(tags)].slice(0, 100)
  for (const tag of uniqueTags) {
    revalidateTag(tag, { expire: 0 })
  }

  return NextResponse.json({
    ok: true,
    revalidated: uniqueTags,
  })
}
