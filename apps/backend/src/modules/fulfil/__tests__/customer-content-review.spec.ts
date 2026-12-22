import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { buildPrintFileFromSnapshot } from "../print-builder"

const DATA_DIR = resolve(process.cwd(), "../../data")

describe("customer content is checked by a person before printing", () => {
  let dir: string
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "pod-content-"))
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  const template = JSON.parse(readFileSync(join(DATA_DIR, "templates/ornament.json"), "utf8")) as {
    version: number
    print_area: Record<string, unknown>
    personaliser_config: { fields: Array<{ id: string; type: string }> } & Record<string, unknown>
  }
  const field = template.personaliser_config.fields.find((f) => f.type === "text")!

  const reasonsFor = async (text: string) =>
    (
      await buildPrintFileFromSnapshot(null, {
        orderId: "order_1",
        lineItemId: "line_1",
        printMode: "text-only",
        dataDir: DATA_DIR,
        devPrintDir: join(dir, "print"),
        maxPixelSide: 200,
        baseUrl: "https://shop.test",
        env: { ASSET_SIGNING_SECRET: "x".repeat(40), NODE_ENV: "test" },
        snapshot: {
          id: "s",
          template_handle: "ornament",
          template_version: template.version,
          resolved_config: { ...template.personaliser_config, print_area: template.print_area },
          canonical_answers: { [field.id]: text },
        },
      })
    ).manualReviewReasons.filter((r) => r.startsWith("Customer text"))

  it("holds brand names and hateful text, and lets ordinary names through", async () => {
    expect(await reasonsFor("The Smiths")).toEqual([])
    expect(await reasonsFor("Nikeisha")).toEqual([])
    expect(await reasonsFor("nike fan")).toEqual(['Customer text contains "nike". Check it before printing.'])
    expect(await reasonsFor("WHITE POWER")).toEqual([
      'Customer text contains "white power". Check it before printing.',
    ])
  })
})
