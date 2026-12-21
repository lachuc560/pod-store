#!/usr/bin/env node
/**
 * F1 scripted check: verifies NO script in scripts/ runs `down -v` against `podstore-prod`
 * and that `down -v` only ever appears scoped to `podstore-prodlocal`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, resolve } from "node:path"

const root = resolve(process.cwd(), "scripts")
const violations = []

function walk(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) {
      walk(full)
    } else if (/\.(sh|mjs|js|ts)$/.test(name) && name !== "check-no-prod-down-v.mjs") {
      const rel = relative(process.cwd(), full).replace(/\\/g, "/")
      const src = readFileSync(full, "utf8")
      const lines = src.split(/\r?\n/)
      lines.forEach((line, idx) => {
        if (/^\s*#/.test(line)) return
        if (/\bdown\b[^\n]*\s(-v|--volumes)\b/.test(line)) {
          // Only allowed in scripts/prod-local.sh AND must explicitly target podstore-prodlocal
          if (rel !== "scripts/prod-local.sh") {
            violations.push(`${rel}:${idx + 1}: 'down -v' is forbidden outside scripts/prod-local.sh`)
          } else if (!/podstore-prodlocal|\$PROJECT_NAME/.test(line)) {
            violations.push(`${rel}:${idx + 1}: 'down -v' must explicitly pass -p podstore-prodlocal`)
          }
          if (/podstore-prod\b/.test(line)) {
            violations.push(`${rel}:${idx + 1}: 'down -v' targets podstore-prod!`)
          }
        }
      })
    }
  }
}

walk(root)

// Also verify prod-local.sh explicitly uses podstore-prodlocal and guards against podstore-prod
const prodLocal = readFileSync(join(root, "prod-local.sh"), "utf8")
if (!prodLocal.includes('PROJECT_NAME="podstore-prodlocal"')) {
  violations.push('scripts/prod-local.sh must set PROJECT_NAME="podstore-prodlocal"')
}
if (!prodLocal.includes("podstore-prod")) {
  violations.push("scripts/prod-local.sh must refuse to run if compose project podstore-prod exists")
}
if (!prodLocal.includes('DOMAIN') || !prodLocal.includes('localhost')) {
  violations.push("scripts/prod-local.sh must refuse to run if DOMAIN is not localhost")
}

if (violations.length > 0) {
  console.error("FAIL: Deployment safety check (F1) failed:")
  for (const v of violations) console.error("  -", v)
  process.exit(1)
}

console.log("PASS: No script runs 'down -v' against podstore-prod; prod-local.sh is isolated to podstore-prodlocal")
