import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import {
  buildIdempotencyKey,
  importReviewsFromDir,
  loadAndValidateReviewCsvDir,
  REQUIRED_COLUMNS,
} from "../import.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const fixturesDir = join(here, "fixtures")
const FIXED_NOW = new Date("2026-12-03T12:00:00Z")

test("validates fixture CSV (including two reviews from the same order_ref) and defaults to dry-run with zero writes", async () => {
  let calledFetch = false
  const result = await importReviewsFromDir({
    dir: fixturesDir,
    live: false,
    now: FIXED_NOW,
    fetchImpl: async () => {
      calledFetch = true
      throw new Error("should not call fetch in dry-run")
    },
  })

  assert.equal(result.ok, true)
  assert.equal(result.mode, "dry-run")
  assert.equal(result.validRows, 4)
  assert.equal(result.created, 0)
  assert.equal(result.targetStatus, "pending")
  assert.equal(calledFetch, false)
})

test("rejects rows missing source, missing external_id, out-of-bounds rating, or remote photo URLs", () => {
  const dir = mkdtempSync(join(tmpdir(), "rev-import-invalid-"))
  try {
    writeFileSync(
      join(dir, "bad.csv"),
      [
        REQUIRED_COLUMNS.join(","),
        'garden,mug,5,Good mug,"Great print quality and fast shipping.",Alice,2026-11-20,,ext-1,https://example.test/r/1,,',
        'garden,mug,5,Good mug,"Great print quality and fast shipping.",Bob,2026-11-20,Etsy,,,,',
        'garden,mug,6,Invalid rating,"Rating out of bounds should fail cleanly.",Carol,2026-11-20,Etsy,ext-3,,ORD-3,',
        'garden,mug,5,Remote photo,"Remote tracking URL must be rejected.",Dave,2026-11-20,Etsy,ext-4,,ORD-4,https://evil.example/tracker.jpg',
      ].join("\n")
    )

    const checked = loadAndValidateReviewCsvDir(dir, { now: FIXED_NOW })
    assert.equal(checked.rows.length, 0)
    assert.ok(checked.errors.some((e) => e.includes("source is required")))
    assert.ok(checked.errors.some((e) => e.includes("external_id is required")))
    assert.ok(checked.errors.some((e) => e.includes("rating must be a whole number from 1 to 5")))
    assert.ok(checked.errors.some((e) => e.includes("remote photo URLs are rejected")))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("live import copies local photo files, imports two reviews from one order, and is idempotent by (source, external_id)", async () => {
  const seenKeys = new Set()
  const postedPayloads = []

  const fakeFetch = async (url, init) => {
    if (String(url).endsWith("/auth/user/emailpass")) {
      return new Response(JSON.stringify({ token: "test-jwt" }), { status: 200 })
    }
    if (String(url).endsWith("/admin/reviews")) {
      const body = JSON.parse(String(init.body))
      postedPayloads.push(body)
      const key = buildIdempotencyKey(body.source, body.external_id)
      if (seenKeys.has(key)) {
        return new Response(JSON.stringify({ ok: true, duplicate: true }), { status: 200 })
      }
      seenKeys.add(key)
      return new Response(
        JSON.stringify({
          ok: true,
          duplicate: false,
          review: { id: `rev_${seenKeys.size}`, status: body.approve === true ? "approved" : "pending" },
        }),
        { status: 201 }
      )
    }
    return new Response("not found", { status: 404 })
  }

  const firstRun = await importReviewsFromDir({
    dir: fixturesDir,
    live: true,
    approve: false,
    now: FIXED_NOW,
    backendUrl: "http://localhost:59000",
    adminEmail: "admin@example.test",
    adminPassword: "secret",
    fetchImpl: fakeFetch,
  })

  assert.equal(firstRun.ok, true)
  assert.equal(firstRun.created, 4)
  assert.equal(firstRun.duplicates, 0)
  assert.equal(firstRun.targetStatus, "pending")
  assert.equal(postedPayloads.every((p) => p.approve === false), true)
  // First row had a local photo copied as base64 payload (never a remote URL)
  assert.equal(Array.isArray(postedPayloads[0].photo_files), true)
  assert.equal(postedPayloads[0].photo_files.length, 1)
  assert.ok(postedPayloads[0].photo_files[0].content_base64.length > 20)

  // Second run with the exact same CSV is 100% idempotent
  const secondRun = await importReviewsFromDir({
    dir: fixturesDir,
    live: true,
    approve: true,
    now: FIXED_NOW,
    backendUrl: "http://localhost:59000",
    adminEmail: "admin@example.test",
    adminPassword: "secret",
    fetchImpl: fakeFetch,
  })

  assert.equal(secondRun.ok, true)
  assert.equal(secondRun.created, 0)
  assert.equal(secondRun.duplicates, 4)
  assert.equal(secondRun.targetStatus, "approved")
})
