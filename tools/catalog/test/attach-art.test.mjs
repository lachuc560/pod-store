import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..")
const sharp = createRequire(join(ROOT, "apps/backend/package.json"))("sharp")
const TOOL = join(ROOT, "tools/catalog/attach-art.mjs")

const png = (width, height) =>
  sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer()

async function withFolders(fn) {
  const dir = mkdtempSync(join(tmpdir(), "attach-art-"))
  try {
    const data = join(dir, "data")
    const from = join(dir, "from")
    mkdirSync(from, { recursive: true })
    for (const part of ["templates", "designs"]) cpSync(join(ROOT, "data", part), join(data, part), { recursive: true })
    const run = (...args) =>
      spawnSync(process.execPath, [TOOL, "--data", data, "--from", from, ...args], { encoding: "utf8" })
    const artOf = (uid) =>
      JSON.parse(readFileSync(join(data, "designs/keepsake.json"), "utf8")).find((d) => d.uid === uid).print_art
    await fn({ data, from, run, artOf })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test("a check changes nothing, --write attaches plain and per-answer files", () =>
  withFolders(async ({ data, from, run, artOf }) => {
    writeFileSync(join(from, "wreath.png"), await png(1200, 1200))
    writeFileSync(join(from, "bunch-3.png"), await png(2700, 1200))
    const check = run()
    assert.equal(check.status, 0, check.stderr)
    assert.equal(artOf("wreath"), undefined)
    assert.equal(existsSync(join(data, "print/wreath.png")), false)

    const saved = run("--write")
    assert.equal(saved.status, 0, saved.stderr)
    assert.deepEqual(artOf("wreath"), { ornament: "print/wreath.png" })
    assert.deepEqual(artOf("bunch"), { "mug@3": "print/bunch-3.png" })
    assert.equal(existsSync(join(data, "print/bunch-3.png")), true)
  }))

test("one wrong file stops the whole batch", () =>
  withFolders(async ({ data, from, run, artOf }) => {
    writeFileSync(join(from, "wreath.png"), await png(1200, 1200))
    writeFileSync(join(from, "garden.png"), await png(3000, 3000)) // square, but a mug wrap is wide
    writeFileSync(join(from, "wreeth.png"), await png(1200, 1200)) // typo in the name
    const result = run("--write")
    assert.equal(result.status, 1)
    assert.match(result.stderr, /garden\.png.*does not have the shape/)
    assert.match(result.stderr, /wreeth\.png.*does not match any design/)
    assert.equal(artOf("wreath"), undefined)
    assert.equal(existsSync(join(data, "print")), false)
  }))
