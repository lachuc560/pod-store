import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { adminImageUrl, adminPreviewSvg } from "../admin-image-url"

const before = { secret: process.env.UPLOAD_SIGNING_SECRET, store: process.env.STOREFRONT_URL }
beforeAll(() => {
  process.env.UPLOAD_SIGNING_SECRET ||= "admin_image_spec_secret_0123456789abcdef0123456789"
  process.env.STOREFRONT_URL = "https://shop.example/"
})
afterAll(() => {
  for (const [k, v] of [["UPLOAD_SIGNING_SECRET", before.secret], ["STOREFRONT_URL", before.store]] as const) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

describe("admin image links", () => {
  it("signs uploads and sends other paths to the storefront", () => {
    expect(adminImageUrl("/api/uploads/podupl_12345678")).toMatch(/^\/admin\/pod\/uploads\/podupl_12345678\/content\?exp=\d+&sig=/)
    expect(adminImageUrl("/img/a.webp")).toBe("https://shop.example/img/a.webp")
    expect(adminImageUrl("data:image/png;base64,AA")).toBe("data:image/png;base64,AA")
    expect(adminImageUrl("//evil.example/x.png")).toBe("//evil.example/x.png")
  })

  it("rewrites preview images only", () => {
    const svg = `<svg><a href="/x"/><image href="/img/a.webp" width="1"/></svg>`
    expect(adminPreviewSvg(svg)).toBe(`<svg><a href="/x"/><image href="https://shop.example/img/a.webp" width="1"/></svg>`)
  })
})
