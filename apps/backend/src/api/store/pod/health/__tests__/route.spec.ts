import { describe, expect, it, vi } from "vitest"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { GET } from "../route"

describe("GET /store/pod/health", () => {
  it("returns ok: true and a version string", async () => {
    const json = vi.fn()
    const status = vi.fn().mockReturnValue({ json })
    const res = { status } as unknown as MedusaResponse
    const req = {} as MedusaRequest

    await GET(req, res)

    expect(status).toHaveBeenCalledWith(200)
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: true,
        version: expect.any(String),
      })
    )
  })
})
