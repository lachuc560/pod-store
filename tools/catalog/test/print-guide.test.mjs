import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const ROOT = resolve(fileURLToPath(import.meta.url), "../../../..")

test("docs/print-guide lists the file sizes the templates ask for today", () => {
  const out = mkdtempSync(join(tmpdir(), "print-guide-"))
  try {
    execFileSync(process.execPath, [join(ROOT, "tools/catalog/print-guide.mjs"), "--out", out], { cwd: ROOT })
    const read = (dir) => readFileSync(join(dir, "files.csv"), "utf8").replaceAll("\r\n", "\n")
    assert.equal(
      read(join(ROOT, "docs/print-guide")),
      read(out),
      "Run: node tools/catalog/print-guide.mjs --out docs/print-guide (keep only files.csv and sheet-*.jpg)"
    )
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})
