#!/usr/bin/env node
/**
 * F4 scripted check: verifies that NO source file under apps/backend/src/
 * directly updates `fulfil_request.status` outside `transitionRequestStatusAtomic` in
 * `apps/backend/src/modules/fulfil/service.ts`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, resolve } from "node:path"

const root = resolve(process.cwd(), "apps/backend/src")
const allowedFile = "modules/fulfil/service.ts"
const violations = []

function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (name === "__tests__" || name === "node_modules" || name === "migrations") continue
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) {
      walk(full)
    } else if (/\.(ts|tsx|js|mjs)$/.test(name)) {
      const rel = relative(root, full).replace(/\\/g, "/")
      const src = readFileSync(full, "utf8")

      // Check for updateFulfilRequests({ ... status: ... }) outside service.ts
      const updateRe = /updateFulfilRequests\s*\(\s*\{[\s\S]*?\}\s*\)/g
      let m
      while ((m = updateRe.exec(src)) !== null) {
        if (/\bstatus\s*:/.test(m[0]) && rel !== allowedFile) {
          const line = src.slice(0, m.index).split("\n").length
          violations.push(`${rel}:${line}: direct updateFulfilRequests with status`)
        }
      }

      // Check for raw SQL UPDATE "fulfil_request" SET ... "status" outside service.ts
      const sqlRe = /UPDATE\s+["']?fulfil_request["']?[\s\S]{0,400}?status\s*=/gi
      while ((m = sqlRe.exec(src)) !== null) {
        if (rel !== allowedFile) {
          const line = src.slice(0, m.index).split("\n").length
          violations.push(`${rel}:${line}: raw SQL UPDATE fulfil_request status`)
        }
      }
    }
  }
}

walk(root)

if (violations.length > 0) {
  console.error("FAIL: Direct fulfil_request.status update found outside transitionRequestStatusAtomic:")
  for (const v of violations) console.error("  -", v)
  process.exit(1)
}

// Verify service.ts itself only updates fulfil_request.status inside transitionRequestStatusAtomic
const svcSrc = readFileSync(join(root, allowedFile), "utf8")
const atomicStart = svcSrc.indexOf("async transitionRequestStatusAtomic(")
const nextMethod = svcSrc.indexOf("async claimRequestForSubmission(", atomicStart)
if (atomicStart === -1 || nextMethod === -1) {
  console.error("FAIL: Could not locate transitionRequestStatusAtomic in service.ts")
  process.exit(1)
}
const outsideAtomic = svcSrc.slice(0, atomicStart) + svcSrc.slice(nextMethod)
if (/updateFulfilRequests\s*\(\s*\{[\s\S]*?\bstatus\s*:/.test(outsideAtomic)) {
  console.error("FAIL: service.ts updates fulfil_request.status outside transitionRequestStatusAtomic")
  process.exit(1)
}
if (/UPDATE\s+["']?fulfil_request["']?[\s\S]{0,400}?status\s*=/i.test(outsideAtomic)) {
  console.error("FAIL: service.ts executes raw SQL UPDATE fulfil_request status outside transitionRequestStatusAtomic")
  process.exit(1)
}

console.log("PASS: All fulfil_request.status updates go exclusively through transitionRequestStatusAtomic")
