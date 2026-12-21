import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import sharp from "sharp"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { cleanupAbandonedUploads } from "../../../../../jobs/cleanup-abandoned-uploads"
import {
  resetUploadRateLimitForTests,
  signUploadUrl,
  UPLOAD_OWNER_HEADER,
} from "../../../../../lib/upload-security"
import { POD_MODULE } from "../../../../../modules/pod"
import { GET } from "../[id]/route"
import { POST, validateAndReencodePhoto } from "../route"

function createMockRes() {
  const headers: Record<string, string> = {}
  let statusCode = 200
  let body: unknown = null
  const res = {
    setHeader(k: string, v: string) {
      headers[k] = v
      return this
    },
    status(code: number) {
      statusCode = code
      return this
    },
    json(payload: unknown) {
      body = payload
      return this
    },
    send(payload: unknown) {
      body = payload
      return this
    },
  } as unknown as MedusaResponse
  return { res, getState: () => ({ statusCode, body, headers }) }
}

describe("store/pod/uploads security, limits, ownership, signed URLs, and cleanup", () => {
  beforeEach(() => {
    process.env.COOKIE_SECRET = "test_signing_secret_for_vitest_only_123456"
    resetUploadRateLimitForTests()
  })

  it("creates pod_upload row, sets httpOnly owner cookie, requires owner or 10-min signed URL, and returns Cache-Control: no-store (A08, A12)", async () => {
    const pngBuf = await sharp({
      create: { width: 80, height: 60, channels: 4, background: { r: 200, g: 40, b: 80, alpha: 0.9 } },
    })
      .png()
      .toBuffer()

    const storedFiles = new Map<string, Buffer>()
    const uploadRows = new Map<string, Record<string, unknown>>()

    const fileModule = {
      createFiles: vi.fn(async (files: Array<{ filename: string; content: string }>) => {
        const f = files[0]
        storedFiles.set(f.filename, Buffer.from(f.content, "base64"))
        return [{ id: f.filename, url: `/static/${f.filename}` }]
      }),
      getAsBuffer: vi.fn(async (id: string) => {
        const buf = storedFiles.get(id)
        if (!buf) throw new Error("not found")
        return buf
      }),
    }

    const podService = {
      listPodUploads: vi.fn(async (filter: { id?: string; owner_token?: string }) => {
        const all = [...uploadRows.values()]
        if (filter.id) return all.filter((r) => r.id === filter.id)
        if (filter.owner_token) return all.filter((r) => r.owner_token === filter.owner_token)
        return all
      }),
      createPodUploads: vi.fn(async (row: Record<string, unknown>) => {
        const created = { id: `podupl_${uploadRows.size + 10000001}`, created_at: new Date(), ...row }
        uploadRows.set(String(created.id), created)
        return created
      }),
    }

    const scope = {
      resolve(key: string) {
        if (key === Modules.FILE) return fileModule
        if (key === POD_MODULE) return podService
        throw new Error(`Unexpected key ${key}`)
      },
    }

    const postMock = createMockRes()
    await POST(
      {
        headers: { host: "localhost:59000" },
        file: {
          buffer: pngBuf,
          mimetype: "image/png",
          originalname: "family.png",
          size: pngBuf.length,
        },
        scope,
      } as unknown as MedusaRequest,
      postMock.res
    )

    const postState = postMock.getState()
    expect(postState.statusCode).toBe(201)
    expect(postState.headers["Set-Cookie"]).toContain("pod_upload_owner=")
    expect(postState.headers["Set-Cookie"]).toContain("HttpOnly")
    expect(postState.headers["Set-Cookie"]).toContain("SameSite=Lax")
    expect(postState.headers["Cache-Control"]).toBe("no-store")

    const payload = postState.body as {
      id: string
      width: number
      height: number
      mime_type: string
    }
    expect(payload.id).toMatch(/^podupl_/)
    expect(payload.width).toBe(80)
    expect(payload.height).toBe(60)
    expect(payload.mime_type).toBe("image/png")

    const cookieMatch = /pod_upload_owner=([^;]+)/.exec(postState.headers["Set-Cookie"])
    expect(cookieMatch).toBeTruthy()
    const ownerToken = decodeURIComponent(cookieMatch![1])

    // Unauthenticated read is rejected with 403
    const unauthMock = createMockRes()
    await GET(
      { params: { id: payload.id }, query: {}, headers: {}, scope } as unknown as MedusaRequest,
      unauthMock.res
    )
    expect(unauthMock.getState().statusCode).toBe(403)
    expect(unauthMock.getState().headers["Cache-Control"]).toBe("no-store")

    // Owner read succeeds with Cache-Control: no-store
    const ownerMock = createMockRes()
    await GET(
      {
        params: { id: payload.id },
        query: {},
        headers: { [UPLOAD_OWNER_HEADER]: ownerToken },
        scope,
      } as unknown as MedusaRequest,
      ownerMock.res
    )
    expect(ownerMock.getState().statusCode).toBe(200)
    expect(ownerMock.getState().headers["Cache-Control"]).toBe("no-store")
    expect(Buffer.isBuffer(ownerMock.getState().body)).toBe(true)

    // Signed URL valid for 10 min succeeds without owner token
    const signed = signUploadUrl(payload.id)
    const signedMock = createMockRes()
    await GET(
      {
        params: { id: payload.id },
        query: { exp: String(signed.exp), sig: signed.sig },
        headers: {},
        scope,
      } as unknown as MedusaRequest,
      signedMock.res
    )
    expect(signedMock.getState().statusCode).toBe(200)

    // Expired signed URL fails with 403
    const expired = signUploadUrl(payload.id, Date.now() - 20 * 60 * 1000)
    const expiredMock = createMockRes()
    await GET(
      {
        params: { id: payload.id },
        query: { exp: String(expired.exp), sig: expired.sig },
        headers: {},
        scope,
      } as unknown as MedusaRequest,
      expiredMock.res
    )
    expect(expiredMock.getState().statusCode).toBe(403)
  })

  it("rejects non-image, SVG, oversized buffers, and animated multi-frame WebP (A09, A13)", async () => {
    await expect(
      validateAndReencodePhoto(Buffer.from("<svg><script>alert(1)</script></svg>"), "image/svg+xml")
    ).rejects.toMatchObject({ status: 400 })

    await expect(
      validateAndReencodePhoto(Buffer.from("not an image"), "image/png")
    ).rejects.toMatchObject({ status: 400 })

    const huge = Buffer.alloc(20 * 1024 * 1024 + 1)
    await expect(validateAndReencodePhoto(huge, "image/jpeg")).rejects.toMatchObject({ status: 413 })

    // Create a genuine 2-frame animated WebP (distinct pixel frames + delay) and verify it is rejected
    const rawFrames = Buffer.alloc(40 * 80 * 4)
    for (let i = 0; i < 40 * 40; i += 1) {
      rawFrames[i * 4] = 255
      rawFrames[i * 4 + 3] = 255
    }
    for (let i = 40 * 40; i < 40 * 80; i += 1) {
      rawFrames[i * 4 + 2] = 255
      rawFrames[i * 4 + 3] = 255
    }
    const twoFrame = await sharp(rawFrames, {
      raw: { width: 40, height: 80, channels: 4, pageHeight: 40 },
    })
      .webp({ delay: [100, 100] })
      .toBuffer()
    await expect(validateAndReencodePhoto(twoFrame, "image/webp")).rejects.toMatchObject({
      status: 400,
    })
  })

  it("enforces 20 uploads per owner token per hour (A09)", async () => {
    const tinyPng = await sharp({
      create: { width: 16, height: 16, channels: 3, background: { r: 100, g: 100, b: 100 } },
    })
      .png()
      .toBuffer()

    const ownerToken = "c".repeat(64)
    const fileModule = {
      createFiles: vi.fn(async (files: Array<{ filename: string }>) => [
        { id: files[0].filename, url: `/static/${files[0].filename}` },
      ]),
    }
    const podService = {
      listPodUploads: vi.fn(async () => []),
      createPodUploads: vi.fn(async (row: Record<string, unknown>) => ({
        id: `podupl_${Math.random().toString(36).slice(2, 12)}`,
        created_at: new Date(),
        ...row,
      })),
    }
    const scope = {
      resolve(key: string) {
        if (key === Modules.FILE) return fileModule
        if (key === POD_MODULE) return podService
        throw new Error(`Unexpected key ${key}`)
      },
    }

    for (let i = 0; i < 20; i += 1) {
      const m = createMockRes()
      await POST(
        {
          headers: { host: "localhost:59000", [UPLOAD_OWNER_HEADER]: ownerToken },
          file: { buffer: tinyPng, mimetype: "image/png", originalname: "a.png", size: tinyPng.length },
          scope,
        } as unknown as MedusaRequest,
        m.res
      )
      expect(m.getState().statusCode).toBe(201)
    }

    // 21st upload in the same hour is rejected with 429
    const blocked = createMockRes()
    await POST(
      {
        headers: { host: "localhost:59000", [UPLOAD_OWNER_HEADER]: ownerToken },
        file: { buffer: tinyPng, mimetype: "image/png", originalname: "a.png", size: tinyPng.length },
        scope,
      } as unknown as MedusaRequest,
      blocked.res
    )
    expect(blocked.getState().statusCode).toBe(429)
  })

  it("cleanupAbandonedUploads deletes unattached uploads older than 24 hours and keeps attached or fresh ones (Item 13)", async () => {
    const now = Date.UTC(2026, 11, 20)
    const twoDaysAgo = new Date(now - 2 * 24 * 60 * 60 * 1000)
    const twoHoursAgo = new Date(now - 2 * 60 * 60 * 1000)

    const rows = [
      {
        id: "podupl_old_orphan",
        storage_key: "file_orphan",
        status: "ready",
        attached_cart_id: null,
        attached_order_id: null,
        attached_entity_id: null,
        created_at: twoDaysAgo,
      },
      {
        id: "podupl_old_in_cart",
        storage_key: "file_cart",
        status: "attached",
        attached_cart_id: "cart_1",
        attached_order_id: null,
        attached_entity_id: null,
        created_at: twoDaysAgo,
      },
      {
        id: "podupl_old_in_review",
        storage_key: "file_review",
        status: "attached",
        attached_cart_id: null,
        attached_order_id: null,
        attached_entity_id: "rev_1",
        created_at: twoDaysAgo,
      },
      {
        id: "podupl_fresh_orphan",
        storage_key: "file_fresh",
        status: "ready",
        attached_cart_id: null,
        attached_order_id: null,
        attached_entity_id: null,
        created_at: twoHoursAgo,
      },
    ]

    const deletedFiles: string[] = []
    const deletedRows: string[] = []
    const logged: string[] = []

    const container = {
      resolve(key: string) {
        if (key === POD_MODULE) {
          return {
            async claimAbandonedUploadsForDeletion(cutoff: Date, limit: number) {
              const claimed: Array<{ id: string; storage_key: string }> = []
              for (const row of rows) {
                if (claimed.length >= limit) break
                if (
                  row.status === "ready" &&
                  !row.attached_cart_id &&
                  !row.attached_order_id &&
                  !row.attached_entity_id &&
                  row.created_at.getTime() < cutoff.getTime()
                ) {
                  row.status = "deleting"
                  claimed.push({ id: row.id, storage_key: row.storage_key })
                }
              }
              return claimed
            },
            async deletePodUploads(ids: string[]) {
              deletedRows.push(...ids)
            },
          }
        }
        if (key === Modules.FILE) {
          return {
            async deleteFiles(ids: string[]) {
              deletedFiles.push(...ids)
            },
          }
        }
        if (key === ContainerRegistrationKeys.LOGGER) {
          return { info: (m: string) => logged.push(m) }
        }
        throw new Error(`Unexpected key ${key}`)
      },
    }

    const res = await cleanupAbandonedUploads(container, now)
    expect(res).toEqual({ claimed: 1, deleted: 1, failed: 0 })
    expect(deletedFiles).toEqual(["file_orphan"])
    expect(deletedRows).toEqual(["podupl_old_orphan"])
    expect(logged[0]).toContain("deleted=1")
  })
})
