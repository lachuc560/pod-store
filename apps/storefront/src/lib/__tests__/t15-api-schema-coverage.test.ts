import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { describe, expect, it } from "vitest"
import * as apiSchemas from "@/lib/api-schemas"

const API_ROOT = resolve(__dirname, "../../app/api")
const RECONCILE_JOB_PATH = resolve(
  __dirname,
  "../../../../backend/src/jobs/reconcile-orphan-uploads.ts"
)

function walkRouteFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...walkRouteFiles(full))
    } else if (entry.name === "route.ts") {
      out.push(full)
    }
  }
  return out.sort()
}

function extractHandlerBlocks(source: string): Array<{ method: string; body: string }> {
  const matches = [
    ...source.matchAll(/export\s+async\s+function\s+(GET|POST|PUT|PATCH|DELETE)\s*\(/g),
  ]
  return matches.map((m, idx) => {
    const start = m.index ?? 0
    const end = idx + 1 < matches.length ? (matches[idx + 1].index ?? source.length) : source.length
    return {
      method: m[1],
      body: source.slice(start, end),
    }
  })
}

describe("N13 & N14: reconciliation job presence and storefront /api mutating schema coverage", () => {
  it("N13: weekly orphan-upload reconciliation job exists and exports scheduled handler", () => {
    expect(statSync(RECONCILE_JOB_PATH).isFile()).toBe(true)
    const src = readFileSync(RECONCILE_JOB_PATH, "utf8")
    expect(src).toContain("export async function reconcileOrphanUploads")
    expect(src).toContain("export const config")
    expect(src).toMatch(/schedule:\s*"/)
  })

  it("N14: walks every storefront /api route file and fails if any mutating JSON handler has no schema", () => {
    const files = walkRouteFiles(API_ROOT)
    expect(files.length).toBeGreaterThanOrEqual(30)

    const exportedSchemaNames = new Set(Object.keys(apiSchemas))
    const violations: string[] = []

    for (const file of files) {
      const rel = relative(API_ROOT, file)
      const src = readFileSync(file, "utf8")
      const handlers = extractHandlerBlocks(src)

      for (const h of handlers) {
        if (h.method === "GET") continue

        // Every mutating handler MUST call guardMutatingRequest
        if (!h.body.includes("guardMutatingRequest(")) {
          violations.push(`${rel} [${h.method}]: missing guardMutatingRequest()`)
          continue
        }

        // Bodyless handlers (`expectedContentType: "none"`) must not read incoming request bodies
        if (/expectedContentType:\s*"none"/.test(h.body)) {
          if (/\b(?:req|request)\.(json|text)\s*\(/.test(h.body) || h.body.includes("readBoundedJsonBody")) {
            violations.push(`${rel} [${h.method}]: declared expectedContentType:"none" yet reads body`)
          }
          continue
        }

        // Multipart streaming handlers (`expectedContentType: "multipart"`) must stream, not parse JSON
        if (/expectedContentType:\s*"multipart"/.test(h.body)) {
          if (!h.body.includes("createBoundedPassThroughStream")) {
            violations.push(`${rel} [${h.method}]: multipart route missing streaming byte limiter`)
          }
          continue
        }

        // Every other mutating handler MUST validate its JSON body with a schema from api-schemas.ts
        const schemaMatches = [...h.body.matchAll(/readBoundedJsonBody[\s\S]{0,200}?schema:\s*([A-Z0-9_]+)/g)]
        if (schemaMatches.length === 0) {
          violations.push(`${rel} [${h.method}]: mutating JSON handler has no schema in readBoundedJsonBody`)
          continue
        }
        for (const sm of schemaMatches) {
          const schemaName = sm[1]
          if (!exportedSchemaNames.has(schemaName)) {
            violations.push(`${rel} [${h.method}]: schema "${schemaName}" is not exported by api-schemas.ts`)
          }
        }
      }
    }

    expect(violations).toEqual([])
  })
})
