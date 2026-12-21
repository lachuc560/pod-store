import { describe, expect, it } from "vitest"
import { examplePlaceholder } from "./element.js"

describe("examplePlaceholder: sample answers read as examples, not filled values", () => {
  it("prefixes a sample with e.g.", () => {
    expect(examplePlaceholder("Grandma's Garden")).toBe("e.g. Grandma's Garden")
  })

  it("trims the sample before prefixing", () => {
    expect(examplePlaceholder("  Milo & Luna  ")).toBe("e.g. Milo & Luna")
  })

  it("does not double the prefix", () => {
    expect(examplePlaceholder("e.g. Est. 2021")).toBe("e.g. Est. 2021")
    expect(examplePlaceholder("E.g. Dog Dad")).toBe("E.g. Dog Dad")
  })

  it("returns an empty string when there is no sample", () => {
    expect(examplePlaceholder("")).toBe("")
    expect(examplePlaceholder("   ")).toBe("")
    expect(examplePlaceholder(undefined)).toBe("")
    expect(examplePlaceholder(null)).toBe("")
  })
})
