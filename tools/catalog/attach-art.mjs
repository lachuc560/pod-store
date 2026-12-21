#!/usr/bin/env node
/**
 * Attaches a folder of finished print files to their designs.
 *
 *   node tools/catalog/attach-art.mjs --from ~/Desktop/print-files          (check only)
 *   node tools/catalog/attach-art.mjs --from ~/Desktop/print-files --write  (copy and save)
 *
 * File names and pixel sizes are the ones listed by print-guide.mjs: "wreath.png", or
 * "bunch-3.png" for the three-flower version. Every file is checked before anything is written.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { printArtKeysFor, resolvePrintArtSpec } from "../../packages/personalizer/dist/esm/index.js"
import { inspectPrintArtPng, resolvePersonaliserConfig } from "./lib.mjs"

const arg = (name) => {
  const at = process.argv.indexOf(name)
  return at > 0 ? process.argv[at + 1] : undefined
}
const write = process.argv.includes("--write")
const dataDir = resolve(arg("--data") || resolve(dirname(fileURLToPath(import.meta.url)), "../../data"))
const fromArg = arg("--from")
if (!fromArg) {
  console.error("Usage: attach-art.mjs --from <folder> [--write]")
  process.exit(2)
}
const from = resolve(fromArg.replace(/^~(?=\/)/, homedir()))
if (!existsSync(from)) {
  console.error(`Folder not found: ${from}`)
  process.exit(2)
}
const given = new Set(readdirSync(from).filter((f) => f.toLowerCase().endsWith(".png")))
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"))
const templates = new Map(
  readdirSync(join(dataDir, "templates"))
    .filter((f) => f.endsWith(".json"))
    .map((f) => readJson(join(dataDir, "templates", f)))
    .map((t) => [t.handle, t])
)

const problems = []
const attached = []
const stillMissing = []
const used = new Set()
const changedFiles = []
const printDir = join(dataDir, "print")

for (const file of readdirSync(join(dataDir, "designs")).filter((f) => f.endsWith(".json"))) {
  const path = join(dataDir, "designs", file)
  const parsed = readJson(path)
  const designs = Array.isArray(parsed) ? parsed : parsed.designs
  let changed = false
  for (const design of designs) {
    for (const handle of design.templates) {
      const tpl = templates.get(handle)
      if (!tpl) continue
      const config = resolvePersonaliserConfig(tpl.personaliser_config, design.overrides, handle, tpl.version)
      const need = resolvePrintArtSpec(config, tpl.print_area)
      for (const key of printArtKeysFor(config, handle)) {
        const suffix = key.includes("@") ? `-${key.split("@")[1]}` : ""
        // A design sold on several products may need one file per product.
        const name = [`${design.uid}--${handle}${suffix}.png`, `${design.uid}${suffix}.png`].find((n) => given.has(n))
        if (!name) {
          if (design.status === "ready" && !design.print_art?.[key]) stillMissing.push(`${design.uid}${suffix}.png (${handle}, ${need.widthPx} x ${need.heightPx} px)`)
          continue
        }
        used.add(name)
        const check = inspectPrintArtPng(readFileSync(join(from, name)), name, need.widthPx, need.heightPx)
        if (!check.ok) {
          problems.push(check.error)
          continue
        }
        design.print_art = { ...(design.print_art || {}), [key]: `print/${name}` }
        changed = true
        attached.push({ name, key, uid: design.uid })
      }
    }
  }
  if (changed) changedFiles.push([path, parsed])
}

for (const name of given) if (!used.has(name)) problems.push(`"${name}" does not match any design`)
for (const p of problems) console.error(`PROBLEM  ${p}`)
for (const a of attached) console.log(`${write && problems.length === 0 ? "ATTACHED" : "OK"}  ${a.name} -> ${a.uid} (${a.key})`)
console.log(`\n${attached.length} file(s) fit, ${problems.length} problem(s), ${stillMissing.length} file(s) still missing.`)
for (const m of stillMissing) console.log(`  missing  ${m}`)

if (problems.length > 0) {
  if (write) console.error("\nNothing was written. Fix the problems above and run again.")
  process.exit(1)
}
if (write) {
  mkdirSync(printDir, { recursive: true })
  for (const name of new Set(attached.map((a) => a.name))) copyFileSync(join(from, name), join(printDir, name))
  for (const [path, parsed] of changedFiles) writeFileSync(path, `${JSON.stringify(parsed, null, 2)}\n`)
  console.log("\nSaved. Next: pnpm catalog:validate, then pnpm catalog:import:live")
}
