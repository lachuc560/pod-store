import { readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { describe, expect, it } from "vitest"

const root = resolve(__dirname, "../../../../..")

describe("preview fonts", () => {
  it("loads every font a template prints with, so the preview matches the print", () => {
    const css = readFileSync(join(root, "apps/storefront/src/app/globals.css"), "utf8")
    const dir = join(root, "data/templates")
    const fonts = new Map<string, string>()
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
      const config = JSON.parse(readFileSync(join(dir, file), "utf8")).personaliser_config
      for (const f of config.fonts ?? []) fonts.set(f.family, f.url)
    }
    expect(fonts.size).toBeGreaterThan(0)
    for (const [family, url] of fonts) {
      const face = css.split("@font-face").find((block) => block.includes(`font-family: "${family}"`))
      expect(face, family).toContain(`url("${url}")`)
    }
  })
})
