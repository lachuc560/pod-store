import { describe, expect, it } from "vitest"
import { normaliseS3Prefix, parsePrintStorageKey } from "../print-builder"

describe("S3 prefix normalisation for private print keys (item 8)", () => {
  it("trims slashes and joins segments", () => {
    expect(normaliseS3Prefix(undefined)).toBe("")
    expect(normaliseS3Prefix("")).toBe("")
    expect(normaliseS3Prefix("/")).toBe("")
    expect(normaliseS3Prefix("prints")).toBe("prints/")
    expect(normaliseS3Prefix("prints/")).toBe("prints/")
    expect(normaliseS3Prefix("/shop//prints/ ")).toBe("shop/prints/")
    expect(normaliseS3Prefix(" shop / prints ")).toBe("shop/prints/")
  })

  it("accepts keys under a prefix with slashes and splits prefix from file name", () => {
    const leaf = "flprint_order1_line1-01JABCDEF.png"
    expect(parsePrintStorageKey(leaf, undefined)).toEqual({ ok: true, prefix: "", leaf })
    expect(parsePrintStorageKey(`shop/prints/${leaf}`, "/shop/prints/")).toEqual({
      ok: true,
      prefix: "shop/prints/",
      leaf,
    })
    expect(parsePrintStorageKey(`prints/${leaf}`, "prints/")).toEqual({ ok: true, prefix: "prints/", leaf })
    // Raw prefix without a trailing slash is glued to the file name by the S3 provider
    expect(parsePrintStorageKey(`prints${leaf}`, "prints")).toEqual({ ok: true, prefix: "prints", leaf })
  })

  it("refuses traversal, unexpected folders and bad characters", () => {
    expect(parsePrintStorageKey("../etc/passwd", "").ok).toBe(false)
    expect(parsePrintStorageKey("other/flprint_a.png", "prints/").ok).toBe(false)
    expect(parsePrintStorageKey("prints/../flprint_a.png", "prints/").ok).toBe(false)
    expect(parsePrintStorageKey("pr ints/flprint_a.png", "pr ints/").ok).toBe(false)
    expect(parsePrintStorageKey("", "prints/").ok).toBe(false)
  })
})
