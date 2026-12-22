import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { computeConfigFingerprint, type PersonaliserConfig } from "@pod-store/personalizer"
import sharp from "sharp"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { GET as productReviewsGet } from "../../api/store/pod/products/[handle]/reviews/route"
import { GET as reviewsHubGet } from "../../api/store/pod/reviews/route"
import { POST as helpfulPost } from "../../api/store/pod/reviews/[id]/helpful/route"
import {
  getOrCreateStableReviewInvite,
  POST as checkEligibilityPost,
} from "../../api/store/pod/reviews/check-eligibility/route"
import { processPendingReviewInviteRequests } from "../../modules/reviews/invite-outbox"
import { POST as uploadsPost } from "../../api/store/pod/uploads/route"
import {
  RateLimitBackendUnavailableError,
  RedisRateLimitStore,
} from "../../api/rate-limit"
import { cleanupAbandonedUploads } from "../../jobs/cleanup-abandoned-uploads"
import { reconcileOrphanUploads } from "../../jobs/reconcile-orphan-uploads"
import {
  buildPrintFileFromSnapshot,
  loadPrivateUploadPhoto,
  PrintUploadOwnershipError,
} from "../../modules/fulfil/print-builder"
import { POD_MODULE } from "../../modules/pod"
import { REVIEWS_MODULE } from "../../modules/reviews"
import {
  getHelpfulDedupStore,
  RedisHelpfulDedupStore,
  setHelpfulDedupStoreForTesting,
} from "../../modules/reviews/helpful-dedup"
import ReviewsModuleService, {
  InvalidReviewQueryError,
  ReviewSubmissionError,
} from "../../modules/reviews/service"
import { signReviewToken } from "../../modules/reviews/signed-link"
import SupportModuleService, {
  SupportTicketError,
  validateAndNormalizeSupportTicket,
} from "../../modules/support/service"
import {
  validateAndSnapshotPersonalisation,
  validateCartLinesForCompletion,
} from "../../workflows/hooks/validate-personalisation"
import { clientIp, signBffAuthHeader } from "../client-ip"
import { resolvePersonaliserConfig } from "../personalizer-config"
import {
  closeAllSharedRedisLimiters,
  createLimiterIoredisClient,
  getSharedRedisLimiter,
  IoredisLimiterAdapter,
} from "../redis-store"
import { validateProductionStartupConfig } from "../startup-config"
import {
  attachPersonalisationUploadToCartAtomic,
  attachPersonalisationUploadToOrderAtomic,
  attachScopedUploadAtomic,
  type KnexQueryLike,
  UploadAttachmentError,
} from "../upload-attachments"

const DATABASE_URL =
  process.env.DATABASE_URL || "postgres://podstore:podstore_dev@127.0.0.1:55433/podstore"
const REDIS_URL = process.env.REDIS_URL || "redis://127.0.0.1:56379"

interface PgClientLike {
  query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>
  release(): void
}

interface PgPoolLike {
  query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>
  connect(): Promise<PgClientLike>
  end(): Promise<void>
}

function toDollarSql(sql: string): string {
  let idx = 0
  return sql.replace(/\?/g, () => `$${++idx}`)
}

function createPgKnexAdapter(pool: PgPoolLike): KnexQueryLike & {
  transaction: <T>(cb: (trx: KnexQueryLike) => Promise<T>) => Promise<T>
} {
  return {
    async raw(sql: string, bindings: unknown[] = []) {
      const res = await pool.query(toDollarSql(sql), bindings)
      return { rows: res.rows }
    },
    async transaction<T>(cb: (trx: KnexQueryLike) => Promise<T>): Promise<T> {
      const client = await pool.connect()
      try {
        await client.query("BEGIN")
        const trx: KnexQueryLike = {
          async raw(sql: string, bindings: unknown[] = []) {
            const res = await client.query(toDollarSql(sql), bindings)
            return { rows: res.rows }
          },
        }
        const out = await cb(trx)
        await client.query("COMMIT")
        return out
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {})
        throw err
      } finally {
        client.release()
      }
    },
  }
}

function createMockRes() {
  const headers: Record<string, string | string[]> = {}
  let statusCode = 200
  let jsonBody: unknown = null
  return {
    setHeader(k: string, v: string | string[]) {
      headers[k.toLowerCase()] = v
    },
    status(code: number) {
      statusCode = code
      return this
    },
    json(body: unknown) {
      jsonBody = body
      return this
    },
    getState() {
      return { statusCode, body: jsonBody, headers }
    },
  }
}

function uid(prefix: string): string {
  return `${prefix}_t14_${randomBytes(6).toString("hex")}`
}

let pool: PgPoolLike
let pg: ReturnType<typeof createPgKnexAdapter>
const prevReviewSecret = process.env.REVIEW_TOKEN_SECRET

beforeAll(async () => {
  if (!process.env.REVIEW_TOKEN_SECRET) {
    process.env.REVIEW_TOKEN_SECRET = "t14_test_review_secret_0123456789abcdef0123456789"
  }
  const req = createRequire(__filename)
  const frameworkPath = req.resolve("@medusajs/framework")
  const pgMod = req(req.resolve("pg", { paths: [frameworkPath] })) as {
    Pool: new (opts: { connectionString: string; max?: number }) => PgPoolLike
  }
  pool = new pgMod.Pool({ connectionString: DATABASE_URL, max: 12 })
  pg = createPgKnexAdapter(pool)
  await pg.raw("SELECT 1")
})

afterAll(async () => {
  if (prevReviewSecret === undefined) delete process.env.REVIEW_TOKEN_SECRET
  else process.env.REVIEW_TOKEN_SECRET = prevReviewSecret
  await closeAllSharedRedisLimiters()
  if (pool) await pool.end()
})

describe("T14 re-review fixes (real Postgres + real Redis)", () => {
  it("Item 1 (N01): 50 concurrent cleanup vs attach races against real Postgres never delete an attached upload or its file", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "t14-n01-"))
    const createdIds: string[] = []
    const oldTime = new Date(Date.now() - 48 * 60 * 60 * 1000)

    try {
      const fileService = {
        async deleteFiles(keys: string[]) {
          for (const k of keys) {
            const fp = join(tempDir, k)
            if (existsSync(fp)) rmSync(fp, { force: true })
          }
        },
      }
      const cleanupContainer = {
        resolve(key: string) {
          if (key === ContainerRegistrationKeys.PG_CONNECTION) return pg
          if (key === Modules.FILE) return fileService
          if (key === ContainerRegistrationKeys.LOGGER) return { info() {}, warn() {} }
          throw new Error(`Unexpected key ${key}`)
        },
      }

      let attachWins = 0
      let cleanupWins = 0

      for (let i = 0; i < 50; i += 1) {
        const id = uid("podupl")
        const storageKey = `private-t14-race-${id}.png`
        const owner = `owner_${id}`
        const cartId = `cart_${id}`
        const filePath = join(tempDir, storageKey)
        writeFileSync(filePath, Buffer.from(`photo-bytes-${i}`))
        createdIds.push(id)

        await pg.raw(
          `insert into "pod_upload" (
             "id", "storage_key", "byte_size", "width", "height", "content_type",
             "owner_token", "status", "purpose", "owner_key",
             "attached_cart_id", "attached_order_id", "attached_entity_type", "attached_entity_id",
             "created_at", "updated_at"
           ) values (?, ?, 16, 1200, 1200, 'image/png', ?, 'ready', 'personalisation', ?, null, null, null, null, ?, ?)`,
          [id, storageKey, owner, owner, oldTime, oldTime]
        )

        const [attachOutcome] = await Promise.all([
          attachPersonalisationUploadToCartAtomic(pg, {
            uploadId: id,
            cartId,
            ownerToken: owner,
          })
            .then(() => ({ ok: true as const }))
            .catch((err) => ({ ok: false as const, err })),
          cleanupAbandonedUploads(cleanupContainer, Date.now()),
        ])

        const rowAfter = (
          await pg.raw(`select "id", "status", "attached_cart_id" from "pod_upload" where "id" = ?`, [id])
        ).rows?.[0]

        if (attachOutcome.ok) {
          attachWins += 1
          // Critical N01 invariant: an attached upload MUST still exist in DB as 'attached' AND its file MUST exist!
          expect(rowAfter).toBeDefined()
          expect(rowAfter?.status).toBe("attached")
          expect(rowAfter?.attached_cart_id).toBe(cartId)
          expect(existsSync(filePath)).toBe(true)
        } else {
          cleanupWins += 1
          // When cleanup claimed first, attach MUST have refused (deleting/not_found) and row was deleted
          expect(attachOutcome.err).toBeInstanceOf(UploadAttachmentError)
          expect(rowAfter).toBeUndefined()
          expect(existsSync(filePath)).toBe(false)
        }
      }

      // Sanity: all 50 iterations cleanly resolved to one winner with zero lost attached files
      expect(attachWins + cleanupWins).toBe(50)
    } finally {
      if (createdIds.length > 0) {
        await pg.raw(`delete from "pod_upload" where "id" = any(?)`, [createdIds])
      }
      rmSync(tempDir, { recursive: true, force: true })
    }
  }, 30_000)

  it("Item 2 (Finding 07): personalization upload checked for owner & purpose at cart add, edit, checkout completion, and print build; placed-order uploads are marked attached and exempt from cleanup", async () => {
    const photoConfig: PersonaliserConfig = {
      version: 1,
      stage: { ratio: 1 },
      fields: [
        {
          id: "photo",
          type: "photo",
          label: "Pet photo",
          required: true,
          minPx: 200,
        },
      ],
    }
    const resolvedCfg = resolvePersonaliserConfig(photoConfig, null, "mug", 1)!
    const fp = computeConfigFingerprint(resolvedCfg)
    const pngBuf = await sharp({
      create: { width: 300, height: 300, channels: 4, background: { r: 220, g: 40, b: 80, alpha: 1 } },
    })
      .png()
      .toBuffer()

    const idPersonalA = uid("podupl")
    const idPersonalB = uid("podupl")
    const idReview = uid("podupl")
    const idSupport = uid("podupl")
    const allIds = [idPersonalA, idPersonalB, idReview, idSupport]
    const cartA = `cart_${randomBytes(8).toString("hex")}`
    const cartB = `cart_${randomBytes(8).toString("hex")}`
    const orderA = `ord_${randomBytes(8).toString("hex")}`
    const orderB = `ord_${randomBytes(8).toString("hex")}`
    const ownerA = `tok_${randomBytes(12).toString("hex")}`
    const ownerB = `tok_${randomBytes(12).toString("hex")}`
    const oldTime = new Date(Date.now() - 48 * 60 * 60 * 1000)

    try {
      const freshTime = new Date()
      for (const row of [
        { id: idPersonalA, purpose: "personalisation", owner: ownerA, createdAt: oldTime },
        { id: idPersonalB, purpose: "personalisation", owner: ownerB, createdAt: freshTime },
        { id: idReview, purpose: "review", owner: ownerA, createdAt: freshTime },
        { id: idSupport, purpose: "support", owner: ownerA, createdAt: freshTime },
      ]) {
        await pg.raw(
          `insert into "pod_upload" (
             "id", "storage_key", "byte_size", "width", "height", "content_type",
             "owner_token", "status", "purpose", "owner_key",
             "created_at", "updated_at"
           ) values (?, ?, ?, 300, 300, 'image/png', ?, 'ready', ?, ?, ?, ?)`,
          [row.id, `key_${row.id}.png`, pngBuf.length, row.owner, row.purpose, row.owner, row.createdAt, row.createdAt]
        )
      }

      const snapshots = new Map<string, Record<string, unknown>>()
      const container = {
        resolve(key: string) {
          if (key === ContainerRegistrationKeys.PG_CONNECTION) return pg
          if (key === ContainerRegistrationKeys.QUERY) {
            return {
              async graph() {
                return {
                  data: [
                    {
                      id: "var_photo_mug",
                      options: [{ value: "11oz", option: { title: "Size" } }],
                      product: {
                        id: "prod_photo_mug",
                        handle: "photo-mug",
                        pod_template: {
                          id: "tpl_photo_mug",
                          handle: "mug",
                          version: 1,
                          print_area: { width_in: 3, height_in: 3, dpi: 150, transparent: true },
                          personaliser_config: photoConfig,
                        },
                        pod_design: {
                          id: "des_photo_mug",
                          uid: "des_photo_mug",
                          overrides: null,
                          print_mode: "text-only",
                          print_art: null,
                        },
                      },
                    },
                  ],
                }
              },
            }
          }
          if (key === POD_MODULE) {
            return {
              async listPodUploads(filter: { id?: string }) {
                if (!filter.id) return []
                const r = await pg.raw(`select * from "pod_upload" where "id" = ? and "deleted_at" is null`, [
                  filter.id,
                ])
                return r.rows || []
              },
              async selectSupplySource() {
                return null
              },
              async createPersonalisationSnapshots(data: Record<string, unknown>) {
                const snap = { id: uid("psnap"), ...data }
                snapshots.set(String(snap.id), snap)
                return snap
              },
              async listPersonalisationSnapshots(filter: { id: string }) {
                const s = snapshots.get(filter.id)
                return s ? [s] : []
              },
            }
          }
          if (key === Modules.FILE) {
            return {
              async getAsBuffer() {
                return pngBuf
              },
              async deleteFiles() {},
            }
          }
          if (key === ContainerRegistrationKeys.LOGGER) {
            return { info() {}, warn() {} }
          }
          throw new Error(`Unexpected key ${key}`)
        },
      }

      const makeMeta = (uploadId: string) => ({
        _template: "mug@1",
        _config: fp,
        _data: { photo: { id: uploadId } },
      })

      // 1. Cart ADD: refuses wrong purpose (review/support) and wrong session owner (ownerB's upload)
      await expect(
        validateAndSnapshotPersonalisation(container, "var_photo_mug", makeMeta(idReview), {
          cartId: cartA,
          ownerToken: ownerA,
          forceNewSnapshot: true,
        })
      ).rejects.toThrow(/cannot be used for product personalization/i)

      await expect(
        validateAndSnapshotPersonalisation(container, "var_photo_mug", makeMeta(idSupport), {
          cartId: cartA,
          ownerToken: ownerA,
          forceNewSnapshot: true,
        })
      ).rejects.toThrow(/cannot be used for product personalization/i)

      await expect(
        validateAndSnapshotPersonalisation(container, "var_photo_mug", makeMeta(idPersonalB), {
          cartId: cartA,
          ownerToken: ownerA,
          forceNewSnapshot: true,
        })
      ).rejects.toThrow(/another session/i)

      // Valid ownerA upload attaches atomically to cartA (`status = 'attached'`)
      const addedA = await validateAndSnapshotPersonalisation(
        container,
        "var_photo_mug",
        makeMeta(idPersonalA),
        { cartId: cartA, ownerToken: ownerA, forceNewSnapshot: true }
      )
      expect(addedA.snapshotId).toBeTruthy()

      // 2. Cart EDIT: another cart (cartB) or another session (ownerB) CANNOT steal idPersonalA
      await expect(
        validateAndSnapshotPersonalisation(container, "var_photo_mug", makeMeta(idPersonalA), {
          cartId: cartB,
          ownerToken: ownerB,
          forceNewSnapshot: true,
        })
      ).rejects.toThrow(/another cart/i)

      await expect(
        validateAndSnapshotPersonalisation(container, "var_photo_mug", makeMeta(idPersonalA), {
          cartId: cartA,
          ownerToken: ownerB,
          forceNewSnapshot: true,
        })
      ).rejects.toThrow(/another session/i)

      // 3. Checkout COMPLETION: cartB referencing idPersonalA (from cartA) is REFUSED
      await expect(
        validateCartLinesForCompletion(
          container,
          {
            id: cartB,
            items: [{ id: "li_b", variant_id: "var_photo_mug", quantity: 1, metadata: addedA.canonicalMetadata }],
          },
          { ownerToken: ownerB }
        )
      ).rejects.toThrow(/another cart/i)

      // CartA completion succeeds
      await expect(
        validateCartLinesForCompletion(
          container,
          {
            id: cartA,
            items: [{ id: "li_a", variant_id: "var_photo_mug", quantity: 1, metadata: addedA.canonicalMetadata }],
          },
          { ownerToken: ownerA }
        )
      ).resolves.toBeUndefined()

      // Mark order attachment (`status = 'attached'`, `attached_order_id = orderA`)
      const boundOrder = await attachPersonalisationUploadToOrderAtomic(pg, {
        uploadId: idPersonalA,
        orderId: orderA,
        cartId: cartA,
        ownerToken: ownerA,
      })
      expect(boundOrder.status).toBe("attached")
      expect(boundOrder.attached_order_id).toBe(orderA)

      // Cleanup job skips order-attached upload even though created_at is 48 hours old!
      await cleanupAbandonedUploads(container, Date.now())
      const afterCleanup = (
        await pg.raw(`select "id", "status", "attached_order_id" from "pod_upload" where "id" = ?`, [
          idPersonalA,
        ])
      ).rows?.[0]
      expect(afterCleanup?.status).toBe("attached")
      expect(afterCleanup?.attached_order_id).toBe(orderA)

      // 4. Print file build: refuses wrong order (orderB), refuses unattached (idPersonalB), refuses wrong purpose (idReview)
      await expect(
        loadPrivateUploadPhoto(container, idPersonalA, { orderId: orderB })
      ).rejects.toBeInstanceOf(PrintUploadOwnershipError)

      await expect(
        loadPrivateUploadPhoto(container, idPersonalB, { orderId: orderA })
      ).rejects.toBeInstanceOf(PrintUploadOwnershipError)

      await expect(
        loadPrivateUploadPhoto(container, idReview, { orderId: orderA })
      ).rejects.toBeInstanceOf(PrintUploadOwnershipError)

      // Print file build for the owning order (orderA) succeeds
      const snapRow = snapshots.get(addedA.snapshotId!)!
      const built = await buildPrintFileFromSnapshot(container, {
        orderId: orderA,
        lineItemId: "li_a",
        snapshot: {
          id: String(snapRow.id),
          template_handle: "mug",
          template_version: 1,
          resolved_config: snapRow.resolved_config as Record<string, unknown>,
          canonical_answers: snapRow.canonical_answers as Record<string, unknown>,
        },
        printMode: "text-only",
        skipPrivateFileStore: true,
        maxPixelSide: 300,
        env: {
          ASSET_SIGNING_SECRET: "t14_asset_secret_0123456789abcdef0123456789",
          PUBLIC_ASSET_BASE_URL: "https://shop.example.com",
        },
      })
      expect(built.pngBuffer.length).toBeGreaterThan(100)
      // A customer photo is always looked at before printing, and that is the only reason here.
      expect(built.manualReviewReasons).toHaveLength(1)
      expect(built.manualReviewReasons[0]).toMatch(/^Customer photo/)
    } finally {
      await pg.raw(`delete from "pod_upload" where "id" = any(?)`, [allIds])
    }
  })

  it("Item 3 (N02): review submission binds photos in the SAME Postgres transaction; failed binding rolls back invite & review so shopper can retry with same link", async () => {
    const inviteId = uid("revinv")
    const orderLineId = uid("ordli")
    const productId = uid("prod")
    const uploadDeleting = uid("podupl")
    const uploadReady = uid("podupl")
    const now = new Date()
    const expires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)

    const signed = signReviewToken({
      invite_id: inviteId,
      order_id: "ord_t14_n02",
      order_line_id: orderLineId,
      product_id: productId,
      product_handle: "t14-test-mug",
      exp: Math.floor(expires.getTime() / 1000),
    })

    const createdReviewIds: string[] = []
    try {
      await pg.raw(
        `insert into "pod_review_invite" (
           "id", "order_id", "order_line_id", "product_id", "product_handle",
           "product_title", "customer_email", "token_hash", "expires_at",
           "sent_at", "used_at", "created_at", "updated_at"
         ) values (?, 'ord_t14_n02', ?, ?, 't14-test-mug', 'Test Mug', 'buyer@example.com', ?, ?, ?, null, ?, ?)`,
        [inviteId, orderLineId, productId, signed.tokenHash, expires, now, now, now]
      )
      await pg.raw(
        `insert into "pod_upload" (
           "id", "storage_key", "byte_size", "width", "height", "content_type",
           "owner_token", "status", "purpose", "owner_key", "created_at", "updated_at"
         ) values
         (?, ?, 100, 400, 400, 'image/jpeg', 'tok_r', 'deleting', 'review', ?, ?, ?),
         (?, ?, 100, 400, 400, 'image/jpeg', 'tok_r', 'ready', 'review', ?, ?, ?)`,
        [uploadDeleting, `k_${uploadDeleting}.jpg`, inviteId, now, now, uploadReady, `k_${uploadReady}.jpg`, inviteId, now, now]
      )

      const runSubmitInRealTx = async (uploadId: string) =>
        pg.transaction(async (trx) => {
          const fakeSvc = Object.assign(
            Object.create(ReviewsModuleService.prototype) as ReviewsModuleService,
            {
              async createReviews(data: Record<string, unknown>) {
                const rid = uid("rev")
                createdReviewIds.push(rid)
                await trx.raw(
                  `insert into "pod_review" (
                     "id", "product_id", "product_handle", "order_id", "order_line_id",
                     "author_name", "author_email", "rating", "title", "body",
                     "photos", "has_photos", "verified", "provenance", "status", "is_demo",
                     "created_at", "updated_at"
                   ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, true, 'verified_order', 'pending', false, ?, ?)`,
                  [
                    rid,
                    data.product_id,
                    data.product_handle,
                    data.order_id,
                    data.order_line_id,
                    data.author_name,
                    data.author_email,
                    data.rating,
                    data.title,
                    data.body,
                    JSON.stringify(data.photos),
                    Boolean(data.has_photos),
                    now,
                    now,
                  ]
                )
                return { id: rid, created_at: now, ...data }
              },
              async createReviewPhotos(items: Array<Record<string, unknown>>) {
                for (const p of items) {
                  await trx.raw(
                    `insert into "pod_review_photo" ("id", "review_id", "product_id", "url", "is_demo", "created_at", "updated_at")
                     values (?, ?, ?, ?, false, ?, ?)`,
                    [uid("rph"), p.review_id, p.product_id, p.url, now, now]
                  )
                }
              },
            }
          )
          const txManager = {
            getConnection: () => ({
              execute: async (sql: string, params?: unknown[]) => (await trx.raw(sql, params)).rows || [],
            }),
          }
          return fakeSvc.submitVerifiedReviewAtomic(
            {
              invite_id: inviteId,
              token_hash: signed.tokenHash,
              product_id: productId,
              product_handle: "t14-test-mug",
              order_id: "ord_t14_n02",
              order_line_id: orderLineId,
              author_name: "Jamie",
              author_email: "buyer@example.com",
              rating: 5,
              title: "Loved this mug",
              body: "Arrived quickly and print quality is crisp.",
              photo_urls: [`/api/uploads/${uploadId}`],
              photo_upload_ids: [uploadId],
            },
            { transactionManager: txManager } as never
          )
        })

      // Attempt 1: binding uploadDeleting MUST fail AND roll back invite consumption + review insert!
      await expect(runSubmitInRealTx(uploadDeleting)).rejects.toBeInstanceOf(ReviewSubmissionError)

      const invAfterFail = (
        await pg.raw(`select "used_at" from "pod_review_invite" where "id" = ?`, [inviteId])
      ).rows?.[0]
      expect(invAfterFail?.used_at).toBeNull()

      const revsAfterFail = (
        await pg.raw(`select "id" from "pod_review" where "order_line_id" = ?`, [orderLineId])
      ).rows
      expect(revsAfterFail).toHaveLength(0)

      // Attempt 2: retry with the SAME invite link and a ready upload succeeds atomically!
      const created = await runSubmitInRealTx(uploadReady)
      expect(created.id).toBeTruthy()

      const invAfterOk = (
        await pg.raw(`select "used_at" from "pod_review_invite" where "id" = ?`, [inviteId])
      ).rows?.[0]
      expect(invAfterOk?.used_at).not.toBeNull()

      const uplAfterOk = (
        await pg.raw(
          `select "status", "attached_entity_type", "attached_entity_id" from "pod_upload" where "id" = ?`,
          [uploadReady]
        )
      ).rows?.[0]
      expect(uplAfterOk).toEqual({
        status: "attached",
        attached_entity_type: "review",
        attached_entity_id: created.id,
      })
    } finally {
      await pg.raw(`delete from "pod_review_photo" where "product_id" = ?`, [productId])
      await pg.raw(`delete from "pod_review" where "order_line_id" = ?`, [orderLineId])
      await pg.raw(`delete from "pod_review_invite" where "id" = ?`, [inviteId])
      await pg.raw(`delete from "pod_upload" where "id" = any(?)`, [[uploadDeleting, uploadReady]])
    }
  })

  it("Items 4 & 17 (N03, N06, 28): support ticket + attachment binding is one Postgres transaction; idempotency key is scoped by (email, key) + payload fingerprint (409 on conflict)", async () => {
    const subKey = `subkey_${randomBytes(10).toString("hex")}`
    const uploadDeleting = uid("podupl")
    const uploadReady = uid("podupl")
    const sharedIdemKey = `t14-idem-${randomBytes(6).toString("hex")}`
    const emailA = `alice_${randomBytes(4).toString("hex")}@example.com`
    const emailB = `bob_${randomBytes(4).toString("hex")}@example.com`
    const now = new Date()

    try {
      await pg.raw(
        `insert into "pod_upload" (
           "id", "storage_key", "byte_size", "width", "height", "content_type",
           "owner_token", "status", "purpose", "owner_key", "created_at", "updated_at"
         ) values
         (?, ?, 100, 400, 400, 'image/jpeg', 'tok_s', 'deleting', 'support', ?, ?, ?),
         (?, ?, 100, 400, 400, 'image/jpeg', 'tok_s', 'ready', 'support', ?, ?, ?)`,
        [uploadDeleting, `k_${uploadDeleting}.jpg`, subKey, now, now, uploadReady, `k_${uploadReady}.jpg`, subKey, now, now]
      )

      const runTicketInRealTx = async (rawBody: Record<string, unknown>, idemKey?: string) => {
        const parsed = validateAndNormalizeSupportTicket(rawBody, idemKey)
        if (!parsed.ok) throw new Error(parsed.error)
        return pg.transaction(async (trx) => {
          const fakeSvc = Object.assign(
            Object.create(SupportModuleService.prototype) as SupportModuleService,
            {
              async listSupportTickets(filter: { email?: string; idempotency_key?: string }) {
                const res = await trx.raw(
                  `select * from "support_ticket" where "email" = ? and "idempotency_key" = ? and "deleted_at" is null limit 1`,
                  [filter.email, filter.idempotency_key]
                )
                return res.rows || []
              },
              async createSupportTickets(data: Record<string, unknown>) {
                const tid = uid("tkt")
                await trx.raw(
                  `insert into "support_ticket" (
                     "id", "ticket_number", "topic", "order_number", "product_handle", "product_title",
                     "email", "message", "photo_url", "photo_upload_id", "idempotency_key", "payload_fingerprint",
                     "email_sent", "status", "created_at", "updated_at"
                   ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, false, 'new', ?, ?)`,
                  [
                    tid,
                    data.ticket_number,
                    data.topic,
                    data.order_number,
                    data.product_handle,
                    data.product_title,
                    data.email,
                    data.message,
                    data.photo_url,
                    data.photo_upload_id,
                    data.idempotency_key,
                    data.payload_fingerprint,
                    now,
                    now,
                  ]
                )
                return { id: tid, created_at: now, ...data }
              },
            }
          )
          const txManager = {
            getConnection: () => ({
              execute: async (sql: string, params?: unknown[]) => (await trx.raw(sql, params)).rows || [],
            }),
          }
          return fakeSvc.createSupportTicketAtomic(
            { data: parsed.data },
            { transactionManager: txManager } as never
          )
        })
      }

      // 1. N03: Attachment binding failure rolls back ticket creation completely (zero tickets in DB)
      await expect(
        runTicketInRealTx(
          {
            topic: "damaged-item",
            email: emailA,
            message: "My mug arrived cracked on arrival.",
            photo_upload_id: uploadDeleting,
            submission_key: subKey,
          },
          sharedIdemKey
        )
      ).rejects.toThrow(/not submitted/i)

      const afterRollback = (
        await pg.raw(`select "id" from "support_ticket" where "email" = ?`, [emailA])
      ).rows
      expect(afterRollback).toHaveLength(0)

      // 2. Valid ready attachment commits both ticket AND upload binding atomically
      const resA1 = await runTicketInRealTx(
        {
          topic: "damaged-item",
          email: emailA,
          message: "My mug arrived cracked on arrival.",
          photo_upload_id: uploadReady,
          submission_key: subKey,
        },
        sharedIdemKey
      )
      expect(resA1.replayed).toBe(false)

      const uplAfter = (
        await pg.raw(
          `select "status", "attached_entity_type", "attached_entity_id" from "pod_upload" where "id" = ?`,
          [uploadReady]
        )
      ).rows?.[0]
      expect(uplAfter).toEqual({
        status: "attached",
        attached_entity_type: "support_ticket",
        attached_entity_id: resA1.ticket.id,
      })

      // 3. N06 / 28: Same email + same key + same payload -> idempotent replay
      const resA2 = await runTicketInRealTx(
        {
          topic: "damaged-item",
          email: emailA,
          message: "My mug arrived cracked on arrival.",
          photo_upload_id: uploadReady,
          submission_key: subKey,
        },
        sharedIdemKey
      )
      expect(resA2.replayed).toBe(true)
      expect(resA2.ticket.id).toBe(resA1.ticket.id)

      // 4. Same email + same key + DIFFERENT payload -> 409 Conflict!
      await expect(
        runTicketInRealTx(
          {
            topic: "shipping",
            email: emailA,
            message: "Completely different message reusing key.",
          },
          sharedIdemKey
        )
      ).rejects.toMatchObject({ status: 409 })

      // 5. DIFFERENT email + SAME key -> succeeds independently (key is scoped to submitter email!)
      const resB = await runTicketInRealTx(
        {
          topic: "shipping",
          email: emailB,
          message: "Bob's independent request with same key.",
        },
        sharedIdemKey
      )
      expect(resB.replayed).toBe(false)
      expect(resB.ticket.id).not.toBe(resA1.ticket.id)
    } finally {
      await pg.raw(`delete from "support_ticket" where "email" in (?, ?)`, [emailA, emailB])
      await pg.raw(`delete from "pod_upload" where "id" = any(?)`, [[uploadDeleting, uploadReady]])
    }
  })

  it("Item 5 (N13): upload row failure compensates by deleting physical file; weekly reconciliation removes >7d orphans with dry-run support", async () => {
    // Part A: compensating delete when createPodUploads throws
    const pngBuf = await sharp({
      create: { width: 200, height: 200, channels: 3, background: { r: 20, g: 120, b: 200 } },
    })
      .png()
      .toBuffer()

    const deletedStoredKeys: string[] = []
    const res = createMockRes()
    await uploadsPost(
      {
        headers: {},
        body: { purpose: "personalisation" },
        socket: { remoteAddress: "127.0.0.1" },
        file: {
          buffer: pngBuf,
          mimetype: "image/png",
          originalname: "photo.png",
          size: pngBuf.length,
        },
        scope: {
          resolve(key: string) {
            if (key === Modules.FILE) {
              return {
                async createFiles() {
                  return [{ id: "private-compensated-pod-upload-personalisation-abc.jpg" }]
                },
                async deleteFiles(ids: string[]) {
                  deletedStoredKeys.push(...ids)
                },
              }
            }
            if (key === POD_MODULE) {
              return {
                async listPodUploads() {
                  return []
                },
                async createPodUploads() {
                  throw new Error("Simulated DB insert failure")
                },
              }
            }
            return {}
          },
        },
      } as never,
      res as never
    )
    expect(res.getState().statusCode).toBe(500)
    expect(deletedStoredKeys).toEqual(["private-compensated-pod-upload-personalisation-abc.jpg"])

    // Part B: weekly reconciliation job against real Postgres + local private upload dir
    const tempDir = mkdtempSync(join(tmpdir(), "t14-n13-reconcile-"))
    const trackedId = uid("podupl")
    const trackedKey = `private-1700000000000-pod-upload-personalisation-tracked-${trackedId}.jpg`
    const oldOrphanKey = `private-1700000000000-pod-upload-personalisation-orphan-old-${trackedId}.jpg`
    const freshOrphanKey = `private-1700000000000-pod-upload-personalisation-orphan-fresh-${trackedId}.jpg`
    const printFileKey = `private-1700000000000-99-ordli_not_an_upload.png`

    try {
      const nowMs = Date.now()
      const tenDaysAgo = new Date(nowMs - 10 * 24 * 60 * 60 * 1000)
      const twoDaysAgo = new Date(nowMs - 2 * 24 * 60 * 60 * 1000)

      for (const [name, mtime] of [
        [trackedKey, tenDaysAgo],
        [oldOrphanKey, tenDaysAgo],
        [freshOrphanKey, twoDaysAgo],
        [printFileKey, tenDaysAgo],
      ] as const) {
        const fp = join(tempDir, name)
        writeFileSync(fp, Buffer.from("dummy"))
        utimesSync(fp, mtime, mtime)
      }

      await pg.raw(
        `insert into "pod_upload" (
           "id", "storage_key", "byte_size", "width", "height", "content_type",
           "owner_token", "status", "purpose", "owner_key", "created_at", "updated_at"
         ) values (?, ?, 5, 100, 100, 'image/jpeg', 'tok', 'ready', 'personalisation', 'tok', ?, ?)`,
        [trackedId, trackedKey, tenDaysAgo, tenDaysAgo]
      )

      const logs: string[] = []
      const container = {
        resolve(key: string) {
          if (key === ContainerRegistrationKeys.PG_CONNECTION) return pg
          if (key === Modules.FILE) {
            return {
              async deleteFiles(keys: string[]) {
                for (const k of keys) rmSync(join(tempDir, k), { force: true })
              },
            }
          }
          if (key === ContainerRegistrationKeys.LOGGER) {
            return { info: (m: string) => logs.push(m), warn: (m: string) => logs.push(m) }
          }
          throw new Error(`Unexpected key ${key}`)
        },
      }

      // Dry run: counts and logs orphan without deleting any file
      const dry = await reconcileOrphanUploads(container, {
        dryRun: true,
        nowMs,
        privateUploadDir: tempDir,
        env: { STORAGE_PROVIDER: "local" },
      })
      expect(dry.dry_run).toBe(true)
      expect(dry.orphans_found).toBe(1)
      expect(dry.deleted).toBe(0)
      expect(dry.orphan_keys).toEqual([oldOrphanKey])
      expect(existsSync(join(tempDir, oldOrphanKey))).toBe(true)
      expect(logs[0]).toContain("orphans_found=1")

      // Live run: deletes ONLY the >7d orphan, keeps tracked row, fresh (<7d) orphan, and print file
      const live = await reconcileOrphanUploads(container, {
        dryRun: false,
        nowMs,
        privateUploadDir: tempDir,
        env: { STORAGE_PROVIDER: "local" },
      })
      expect(live.deleted).toBe(1)
      expect(existsSync(join(tempDir, oldOrphanKey))).toBe(false)
      expect(existsSync(join(tempDir, trackedKey))).toBe(true)
      expect(existsSync(join(tempDir, freshOrphanKey))).toBe(true)
      expect(existsSync(join(tempDir, printFileKey))).toBe(true)
    } finally {
      await pg.raw(`delete from "pod_upload" where "id" = ?`, [trackedId])
      rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it("Item 6 (N04): hand-written redis-client.ts is removed; ioredis shared connection handles password + DB 1 concurrently and survives podstore-redis-1 container restart mid-burst", async () => {
    // 1. Verify hand-written redis-client.ts is deleted and shared connection is reused
    expect(existsSync(resolve(__dirname, "../redis-client.ts"))).toBe(false)
    const sharedA = getSharedRedisLimiter(REDIS_URL)
    const sharedB = getSharedRedisLimiter(REDIS_URL)
    expect(sharedA).toBe(sharedB)
    expect(sharedA.client.options.enableOfflineQueue).toBe(false)
    expect(sharedA.client.options.commandTimeout).toBeLessThanOrEqual(2000)

    // 2. Test with authenticated Redis user + password + DB 1 (via Redis ACL on podstore-redis-1)
    const aclUser = `t14_user_${randomBytes(4).toString("hex")}`
    const aclPass = `t14_pass_${randomBytes(8).toString("hex")}`
    const db1Key = `pod:rl:t14db1:${randomBytes(6).toString("hex")}`

    execFileSync("docker", [
      "exec",
      "podstore-redis-1",
      "redis-cli",
      "ACL",
      "SETUSER",
      aclUser,
      "on",
      `>${aclPass}`,
      "~*",
      "&*",
      "+@all",
    ])

    const authClient = createLimiterIoredisClient(
      `redis://${aclUser}:${aclPass}@127.0.0.1:56379/1`,
      { commandTimeoutMs: 1500 }
    )
    const authAdapter = new IoredisLimiterAdapter(authClient, true)

    const badPassClient = createLimiterIoredisClient(
      `redis://${aclUser}:wrong_password@127.0.0.1:56379/1`,
      { commandTimeoutMs: 800 }
    )
    const badPassAdapter = new IoredisLimiterAdapter(badPassClient, true)

    try {
      // Wait for authClient ready (AUTH + SELECT 1 completed before commands)
      await new Promise<void>((res, rej) => {
        if (authClient.status === "ready") return res()
        authClient.once("ready", () => res())
        authClient.once("error", rej)
      })

      // Fire 20 concurrent limiter hits against DB 1 with authentication
      const hits = await Promise.all(
        Array.from({ length: 20 }, () => authAdapter.atomicIncrWithExpiry(db1Key, 30_000))
      )
      const counts = hits.map((h) => h.count).sort((a, b) => a - b)
      expect(counts).toEqual(Array.from({ length: 20 }, (_, i) => i + 1))

      // Verify key landed in DB 1 and NOT in DB 0
      const inDb1 = execFileSync("docker", [
        "exec",
        "podstore-redis-1",
        "redis-cli",
        "-n",
        "1",
        "GET",
        db1Key,
      ])
        .toString("utf8")
        .trim()
      const inDb0 = execFileSync("docker", [
        "exec",
        "podstore-redis-1",
        "redis-cli",
        "-n",
        "0",
        "GET",
        db1Key,
      ])
        .toString("utf8")
        .trim()
      expect(inDb1).toBe("20")
      expect(inDb0).toBe("")

      // Wrong password fails closed in production (RateLimitBackendUnavailableError)
      const prodBadStore = new RedisRateLimitStore({
        redisClient: badPassAdapter,
        failClosed: true,
      })
      await expect(prodBadStore.hit("badauth", 10_000)).rejects.toBeInstanceOf(
        RateLimitBackendUnavailableError
      )
    } finally {
      await authClient.del(db1Key).catch(() => {})
      await authAdapter.close().catch(() => {})
      await badPassAdapter.close().catch(() => {})
      execFileSync("docker", ["exec", "podstore-redis-1", "redis-cli", "ACL", "DELUSER", aclUser])
    }

    // 3. Test container restart of podstore-redis-1 mid-burst with failClosed=true + auto-reconnect
    const burstKey = `t14burst_${randomBytes(6).toString("hex")}`
    const burstClient = createLimiterIoredisClient(REDIS_URL, { commandTimeoutMs: 1000 })
    const burstAdapter = new IoredisLimiterAdapter(burstClient, true)
    const prodStore = new RedisRateLimitStore({
      redisClient: burstAdapter,
      failClosed: true,
    })

    try {
      await new Promise<void>((res, rej) => {
        if (burstClient.status === "ready") return res()
        burstClient.once("ready", () => res())
        burstClient.once("error", rej)
      })

      const preHit = await prodStore.hit(burstKey, 30_000)
      expect(preHit.count).toBe(1)

      // Restart podstore-redis-1 container while issuing hits
      execFileSync("docker", ["restart", "podstore-redis-1"])

      // Wait for container to accept PONG again and ioredis to reconnect cleanly
      let recovered = false
      const deadline = Date.now() + 15_000
      while (Date.now() < deadline) {
        try {
          const hit = await prodStore.hit(burstKey, 30_000)
          if (hit.count >= 1) {
            recovered = true
            break
          }
        } catch (err) {
          // While disconnected, fail-closed MUST throw RateLimitBackendUnavailableError (never queue)
          expect(err).toBeInstanceOf(RateLimitBackendUnavailableError)
          await new Promise((r) => setTimeout(r, 200))
        }
      }
      expect(recovered).toBe(true)
    } finally {
      await burstClient.del(`pod:rl:${burstKey}`).catch(() => {})
      await burstAdapter.close().catch(() => {})
    }
  }, 30_000)

  it("Items 7 & 8 (backend): clientIp enforces valid 60s X-BFF-Auth HMAC; backend startup refuses missing/non-https STORE_URL", () => {
    const secret = "t14_backend_bff_secret_0123456789abcdef0123456789"
    const nowMs = Date.UTC(2026, 11, 4, 12, 0, 0)

    // Unsigned forwarded header from trusted proxy peer -> IGNORED (returns peer 127.0.0.1)
    expect(
      clientIp(
        { socket: { remoteAddress: "127.0.0.1" }, headers: { "x-forwarded-for": "203.0.113.5" } },
        { BFF_AUTH_SECRET: secret },
        nowMs
      )
    ).toBe("127.0.0.1")

    // Expired (> 60s old) signature -> IGNORED
    const expiredSig = signBffAuthHeader("203.0.113.5", secret, nowMs - 65_000)!
    expect(
      clientIp(
        {
          socket: { remoteAddress: "127.0.0.1" },
          headers: { "x-forwarded-for": "203.0.113.5", "x-bff-auth": expiredSig },
        },
        { BFF_AUTH_SECRET: secret },
        nowMs
      )
    ).toBe("127.0.0.1")

    // Tampered IP with signature for another IP -> IGNORED
    const sigForOther = signBffAuthHeader("203.0.113.5", secret, nowMs)!
    expect(
      clientIp(
        {
          socket: { remoteAddress: "127.0.0.1" },
          headers: { "x-forwarded-for": "203.0.113.99", "x-bff-auth": sigForOther },
        },
        { BFF_AUTH_SECRET: secret },
        nowMs
      )
    ).toBe("127.0.0.1")

    // Valid signature within 60s -> ACCEPTED
    expect(
      clientIp(
        {
          socket: { remoteAddress: "127.0.0.1" },
          headers: { "x-forwarded-for": "203.0.113.5", "x-bff-auth": sigForOther },
        },
        { BFF_AUTH_SECRET: secret },
        nowMs + 30_000
      )
    ).toBe("203.0.113.5")

    // Item 8: backend startup config rejects missing or non-https STORE_URL unless localhost
    const baseProdEnv = {
      NODE_ENV: "production",
      DATABASE_URL: "postgres://podstore:r4nd0m_pr0d_db_p4ssw0rd_987654@postgres:5432/podstore",
      JWT_SECRET: "prod_jwt_k9x2m7q4v8b1n5c3z6w0r2t8y4u6i9o1",
      COOKIE_SECRET: "prod_cookie_a1s2d3f4g5h6j7k8l9q0w1e2r3t4",
      REVIEW_TOKEN_SECRET: "prod_review_z9x8c7v6b5n4m3l2k1j0h9g8f7d6",
      REVALIDATE_SECRET: "prod_reval_q1w2e3r4t5y6u7i8o9p0a1s2d3f4",
      ASSET_SIGNING_SECRET: "prod_asset_m1n2b3v4c5x6z7a8s9d0f1g2h3j4",
      BFF_AUTH_SECRET: "prod_bff_p9o8i7u6y5t4r3e2w1q0z9x8c7v6b5n4",
      MEILI_MASTER_KEY: "prod_meili_master_9f8e7d6c5b4a3210fedcba98",
      MEILI_INDEX_KEY: "prod_meili_index_1a2b3c4d5e6f708192a3b4c5",
      MEILI_SEARCH_KEY: "prod_meili_search_0f1e2d3c4b5a69788796a5b4",
      ALLOW_NO_LIVE_PAYMENTS: "1",
      ALLOW_FILE_MAIL: "1",
      ALLOW_DRY_FULFIL: "1",
      ALLOW_PLACEHOLDER_TAX: "1",
      ALLOW_PLACEHOLDER_COSTS: "1",
    }
    const missingRes = validateProductionStartupConfig(baseProdEnv)
    expect(missingRes.ok).toBe(false)
    if (!missingRes.ok) {
      expect(missingRes.issues.some((i) => i.code === "invalid_store_url")).toBe(true)
    }

    const httpNonLocalRes = validateProductionStartupConfig({
      ...baseProdEnv,
      STORE_URL: "http://shop.example.com",
    })
    expect(httpNonLocalRes.ok).toBe(false)
    if (!httpNonLocalRes.ok) {
      expect(httpNonLocalRes.issues.some((i) => i.code === "invalid_store_url")).toBe(true)
    }

    const httpLocalRes = validateProductionStartupConfig({
      ...baseProdEnv,
      STORE_URL: "http://localhost:58000",
    })
    expect(httpLocalRes.ok).toBe(true)
  })

  it("Item 11 (09): signed-in helpful vote is unique per customer across IPs/cookies; anonymous shopper is limited to 1 vote per IP per 24h in Redis", async () => {
    const reviewId = uid("rev")
    const productId = uid("prod")
    const orderLineId = uid("ordli")
    const now = new Date()
    const prevStore = getHelpfulDedupStore()
    const redisDedup = new RedisHelpfulDedupStore({ redisUrl: REDIS_URL, failClosed: true })
    setHelpfulDedupStoreForTesting(redisDedup)

    try {
      await pg.raw(
        `insert into "pod_review" (
           "id", "product_id", "product_handle", "order_id", "order_line_id",
           "author_name", "author_email", "rating", "title", "body",
           "verified", "provenance", "status", "is_demo", "created_at", "updated_at"
         ) values (?, ?, 't14-vote-mug', 'ord_v', ?, 'Tester', 't@example.com', 5, 'Great', 'Awesome mug quality', true, 'verified_order', 'approved', false, ?, ?)`,
        [reviewId, productId, orderLineId, now, now]
      )

      const bffSecret = "t14_vote_bff_secret_0123456789abcdef0123456789"
      const prevBff = process.env.BFF_AUTH_SECRET
      process.env.BFF_AUTH_SECRET = bffSecret

      const scope = {
        resolve(key: string) {
          if (key === REVIEWS_MODULE) {
            return {
              async listReviews(filter: { id: string }) {
                const r = await pg.raw(
                  `select * from "pod_review" where "id" = ? and "status" = 'approved' and "deleted_at" is null`,
                  [filter.id]
                )
                return r.rows || []
              },
              async listReviewHelpfulVotes(filter: { review_id: string; voter_hash: string }) {
                const r = await pg.raw(
                  `select * from "pod_review_helpful_vote" where "review_id" = ? and "voter_hash" = ? and "deleted_at" is null`,
                  [filter.review_id, filter.voter_hash]
                )
                return r.rows || []
              },
              async createReviewHelpfulVotes(data: { review_id: string; voter_hash: string }) {
                await pg.raw(
                  `insert into "pod_review_helpful_vote" ("id", "review_id", "voter_hash", "is_demo", "created_at", "updated_at")
                   values (?, ?, ?, false, ?, ?)`,
                  [uid("rhv"), data.review_id, data.voter_hash, now, now]
                )
              },
              async countHelpfulVotesByReviewIds(ids: string[]) {
                const r = await pg.raw(
                  `select "review_id", count(*)::int as c from "pod_review_helpful_vote" where "review_id" = any(?) and "deleted_at" is null group by "review_id"`,
                  [ids]
                )
                const map = new Map<string, number>()
                for (const row of r.rows || []) map.set(String(row.review_id), Number(row.c))
                return map
              },
            }
          }
          return {}
        },
      }

      try {
        const makeVoteReq = (customerId: string | null, ip: string) => ({
          params: { id: reviewId },
          socket: { remoteAddress: "127.0.0.1" },
          headers: {
            "x-forwarded-for": ip,
            "x-bff-auth": signBffAuthHeader(ip, bffSecret) || "",
          },
          auth_context: customerId ? { actor_type: "customer", actor_id: customerId } : undefined,
          scope,
        })

        // Signed-in customer A votes from IP 1 -> added
        const rA1 = createMockRes()
        await helpfulPost(makeVoteReq("cus_t14_A", "198.51.100.10") as never, rA1 as never)
        expect((rA1.getState().body as { added: boolean; helpful_count: number }).added).toBe(true)
        expect((rA1.getState().body as { helpful_count: number }).helpful_count).toBe(1)

        // Same customer A from DIFFERENT IP with NO cookie -> already_voted (unique per customer!)
        const rA2 = createMockRes()
        await helpfulPost(makeVoteReq("cus_t14_A", "198.51.100.99") as never, rA2 as never)
        expect((rA2.getState().body as { added: boolean; already_voted: boolean }).added).toBe(false)
        expect((rA2.getState().body as { already_voted: boolean }).already_voted).toBe(true)

        // Different signed-in customer B from SAME IP as A -> added!
        const rB1 = createMockRes()
        await helpfulPost(makeVoteReq("cus_t14_B", "198.51.100.10") as never, rB1 as never)
        expect((rB1.getState().body as { added: boolean; helpful_count: number }).added).toBe(true)
        expect((rB1.getState().body as { helpful_count: number }).helpful_count).toBe(2)

        // Anonymous shopper from IP 203.0.113.77 votes once -> added
        const rAnon1 = createMockRes()
        await helpfulPost(makeVoteReq(null, "203.0.113.77") as never, rAnon1 as never)
        expect((rAnon1.getState().body as { added: boolean; helpful_count: number }).added).toBe(true)
        expect((rAnon1.getState().body as { helpful_count: number }).helpful_count).toBe(3)

        // Same anonymous IP deletes cookie and retries -> blocked by 24h Redis IP dedup!
        const rAnon2 = createMockRes()
        await helpfulPost(makeVoteReq(null, "203.0.113.77") as never, rAnon2 as never)
        expect((rAnon2.getState().body as { added: boolean; already_voted: boolean }).added).toBe(false)
        expect((rAnon2.getState().body as { already_voted: boolean }).already_voted).toBe(true)
      } finally {
        process.env.BFF_AUTH_SECRET = prevBff
      }
    } finally {
      setHelpfulDedupStoreForTesting(prevStore)
      await pg.raw(`delete from "pod_review_helpful_vote" where "review_id" = ?`, [reviewId])
      await pg.raw(`delete from "pod_review" where "id" = ?`, [reviewId])
    }
  })

  it("Item 12 (11, 14): queries pg_indexes for all 3 unique review constraints and proves duplicate DB inserts fail with 23505", async () => {
    const idxRes = await pg.raw(
      `select tablename, indexname, indexdef
       from pg_indexes
       where schemaname = 'public'
         and indexname in (
           'IDX_pod_review_order_line_id_unique',
           'IDX_pod_review_source_external_id_unique',
           'IDX_pod_review_helpful_vote_unique'
         )`
    )
    const names = new Set((idxRes.rows || []).map((r) => String(r.indexname)))
    expect(names.has("IDX_pod_review_order_line_id_unique")).toBe(true)
    expect(names.has("IDX_pod_review_source_external_id_unique")).toBe(true)
    expect(names.has("IDX_pod_review_helpful_vote_unique")).toBe(true)

    const rev1 = uid("rev")
    const rev2 = uid("rev")
    const rev3 = uid("rev")
    const rev4 = uid("rev")
    const vote1 = uid("rhv")
    const vote2 = uid("rhv")
    const orderLineId = uid("ordli")
    const extId = uid("ext")
    const voterHash = uid("vh")
    const now = new Date()

    try {
      // 1. Duplicate order_line_id fails with 23505
      await pg.raw(
        `insert into "pod_review" ("id", "product_id", "product_handle", "order_id", "order_line_id", "author_name", "author_email", "rating", "title", "body", "verified", "provenance", "status", "is_demo", "created_at", "updated_at")
         values (?, 'prod_u', 'u-mug', 'ord_u', ?, 'A', 'a@example.com', 5, 'T1', 'Body one text', true, 'verified_order', 'approved', false, ?, ?)`,
        [rev1, orderLineId, now, now]
      )
      await expect(
        pg.raw(
          `insert into "pod_review" ("id", "product_id", "product_handle", "order_id", "order_line_id", "author_name", "author_email", "rating", "title", "body", "verified", "provenance", "status", "is_demo", "created_at", "updated_at")
           values (?, 'prod_u', 'u-mug', 'ord_u', ?, 'B', 'b@example.com', 5, 'T2', 'Body two text', true, 'verified_order', 'approved', false, ?, ?)`,
          [rev2, orderLineId, now, now]
        )
      ).rejects.toMatchObject({ code: "23505" })

      // 2. Duplicate (lower(source), external_id) fails with 23505
      await pg.raw(
        `insert into "pod_review" ("id", "product_id", "product_handle", "order_id", "order_line_id", "author_name", "author_email", "rating", "title", "body", "verified", "provenance", "source", "external_id", "status", "is_demo", "created_at", "updated_at")
         values (?, 'prod_u', 'u-mug', 'import', ?, 'C', 'c@example.com', 5, 'T3', 'Imported body', false, 'imported', 'Etsy', ?, 'approved', false, ?, ?)`,
        [rev3, uid("ordli"), extId, now, now]
      )
      await expect(
        pg.raw(
          `insert into "pod_review" ("id", "product_id", "product_handle", "order_id", "order_line_id", "author_name", "author_email", "rating", "title", "body", "verified", "provenance", "source", "external_id", "status", "is_demo", "created_at", "updated_at")
           values (?, 'prod_u', 'u-mug', 'import', ?, 'D', 'd@example.com', 4, 'T4', 'Dup imported', false, 'imported', 'etsy', ?, 'approved', false, ?, ?)`,
          [rev4, uid("ordli"), extId, now, now]
        )
      ).rejects.toMatchObject({ code: "23505" })

      // 3. Duplicate (review_id, voter_hash) fails with 23505
      await pg.raw(
        `insert into "pod_review_helpful_vote" ("id", "review_id", "voter_hash", "is_demo", "created_at", "updated_at")
         values (?, ?, ?, false, ?, ?)`,
        [vote1, rev1, voterHash, now, now]
      )
      await expect(
        pg.raw(
          `insert into "pod_review_helpful_vote" ("id", "review_id", "voter_hash", "is_demo", "created_at", "updated_at")
           values (?, ?, ?, false, ?, ?)`,
          [vote2, rev1, voterHash, now, now]
        )
      ).rejects.toMatchObject({ code: "23505" })
    } finally {
      await pg.raw(`delete from "pod_review_helpful_vote" where "review_id" = ?`, [rev1])
      await pg.raw(`delete from "pod_review" where "id" = any(?)`, [[rev1, rev2, rev3, rev4]])
    }
  })

  it("Item 13 (12, N11): parallel invite upserts create exactly 1 invite; 20 timings each way for unauth eligibility differ by < 30ms average", async () => {
    const orderLineId = uid("ordli")
    const productId = uid("prod")

    try {
      // 1. 10 parallel upserts against real Postgres -> exactly 1 row & identical inviteId
      const match = {
        order_id: "ord_t14_par",
        order_line_id: orderLineId,
        product_id: productId,
        product_handle: "t14-par-mug",
        product_title: "Parallel Mug",
        customer_email: "buyer@example.com",
      }
      const fakeSvc = {} as unknown as ReviewsModuleService
      const results = await Promise.all(
        Array.from({ length: 10 }, () => getOrCreateStableReviewInvite(fakeSvc, match, Date.now(), pg))
      )
      const uniqueIds = new Set(results.map((r) => r.inviteId))
      expect(uniqueIds.size).toBe(1)

      const dbCount = (
        await pg.raw(
          `select count(*)::int as c from "pod_review_invite" where "order_line_id" = ? and "deleted_at" is null`,
          [orderLineId]
        )
      ).rows?.[0]?.c
      expect(Number(dbCount)).toBe(1)

      // 2. Timing check: 20 calls for existing eligible order (with slow 80ms notification provider!)
      //    vs 20 calls for nonexistent order — average difference MUST be < 30ms because response is sent first!
      const sentNotifications: Array<{ to: string }> = []
      const makeScope = (exists: boolean) => ({
        resolve(key: string) {
          if (key === ContainerRegistrationKeys.PG_CONNECTION) return pg
          if (key === ContainerRegistrationKeys.QUERY) {
            return {
              async graph() {
                await new Promise((r) => setTimeout(r, exists ? 25 : 2))
                if (!exists) return { data: [] }
                return {
                  data: [
                    {
                      id: "ord_t14_timing",
                      display_id: 7777,
                      email: "buyer@example.com",
                      customer_id: null,
                      status: "completed",
                      fulfillments: [
                        {
                          delivered_at: new Date(Date.now() - 3600_000).toISOString(),
                          canceled_at: null,
                          items: [{ line_item_id: orderLineId, quantity: 1 }],
                        },
                      ],
                      items: [
                        {
                          id: orderLineId,
                          title: "Parallel Mug",
                          product_id: productId,
                          product_handle: "t14-par-mug",
                        },
                      ],
                    },
                  ],
                }
              },
            }
          }
          if (key === REVIEWS_MODULE) {
            return {
              async listReviews() {
                return []
              },
              async listPodReviews() {
                return []
              },
            }
          }
          if (key === Modules.NOTIFICATION) {
            return {
              async createNotifications(input: { to: string }) {
                await new Promise((r) => setTimeout(r, 80)) // deliberately slow SMTP!
                sentNotifications.push(input)
              },
            }
          }
          throw new Error(`Not registered: ${key}`)
        },
      })

      const existingTimes: number[] = []
      const missingTimes: number[] = []
      for (let i = 0; i < 20; i += 1) {
        const t0 = performance.now()
        const res1 = createMockRes()
        await checkEligibilityPost(
          {
            body: { order_number: "#7777", email: "buyer@example.com", product_handle: "t14-par-mug" },
            scope: makeScope(true),
          } as never,
          res1 as never
        )
        existingTimes.push(performance.now() - t0)

        const t1 = performance.now()
        const res2 = createMockRes()
        await checkEligibilityPost(
          {
            body: { order_number: "#99999", email: "missing@example.com", product_handle: "t14-par-mug" },
            scope: makeScope(false),
          } as never,
          res2 as never
        )
        missingTimes.push(performance.now() - t1)
      }

      const avgExisting = existingTimes.reduce((a, b) => a + b, 0) / existingTimes.length
      const avgMissing = missingTimes.reduce((a, b) => a + b, 0) / missingTimes.length
      expect(Math.abs(avgExisting - avgMissing)).toBeLessThan(30)

      // Process durable outbox worker and confirm emails were dispatched AFTER response
      const workerScope = makeScope(true)
      const workerResult = await processPendingReviewInviteRequests(workerScope as never)
      expect(workerResult.sent).toBeGreaterThanOrEqual(20)
      expect(sentNotifications.length).toBeGreaterThanOrEqual(20)
    } finally {
      await pg.raw(`delete from "fulfil_email_outbox" where "request_id" = 'review_invite_request' and "order_id" in ('#7777', '#9999')`)
      await pg.raw(`delete from "pod_review_invite" where "order_line_id" = ?`, [orderLineId])
    }
  })

  it("Items 14, 15, 16 (N07, N08, N09, N10, N12, 26): DB-side topic filtering beyond 30 rows, 400 on limit > max, SQL GROUP BY >500 aggregates, transactional moderation deltas, approved-only photo total, stable gallery/topics", async () => {
    const prodId = uid("prod")
    const prodHandle = `t14-rev-${randomBytes(4).toString("hex")}`
    const svc = Object.create(ReviewsModuleService.prototype) as ReviewsModuleService
    const insertedReviewIds: string[] = []
    const bulkAggProductIds: string[] = []
    const now = Date.now()

    try {
      // --- Item 14 (N07, 26): 35 newer reviews WITHOUT shipping + 5 older reviews WITH shipping ---
      for (let i = 0; i < 40; i += 1) {
        const rid = uid("rev")
        insertedReviewIds.push(rid)
        const isOldShipping = i < 5
        const created = new Date(now - (40 - i) * 60_000)
        const title = isOldShipping ? "Fast shipping and safe delivery" : `Lovely gift number ${i}`
        const body = isOldShipping
          ? "Arrived quickly with fast shipping and protective box."
          : "Really nice mug, crisp print and lovely ceramic feel."
        await pg.raw(
          `insert into "pod_review" (
             "id", "product_id", "product_handle", "order_id", "order_line_id",
             "author_name", "author_email", "rating", "title", "body",
             "photos", "has_photos", "verified", "provenance", "status", "is_demo",
             "created_at", "updated_at"
           ) values (?, ?, ?, 'ord_t14', ?, 'Shopper', 's@example.com', 5, ?, ?, '{"items":[]}'::jsonb, false, true, 'verified_order', 'approved', false, ?, ?)`,
          [rid, prodId, prodHandle, uid("ordli"), title, body, created, created]
        )
      }

      // Backfill topics into pod_review_topic
      await svc.backfillAllReviewTopics(pg)

      // Topic filter in DB BEFORE paging finds all 5 older shipping-speed reviews (never truncated by top 30!)
      const shippingPage = await svc.listApprovedReviewsPaged({
        product_id: prodId,
        topic: "shipping-speed",
        page: 1,
        limit: 10,
        maxLimit: 20,
        includeDemo: false,
        pg,
      })
      expect(shippingPage.total).toBe(5)
      expect(shippingPage.reviews).toHaveLength(5)

      // No hidden cap behind 500: limit=500 throws 400 InvalidReviewQueryError AND route returns 400
      await expect(
        svc.listApprovedReviewsPaged({
          product_id: prodId,
          limit: 500,
          maxLimit: 30,
          pg,
        })
      ).rejects.toBeInstanceOf(InvalidReviewQueryError)

      const hubRes400 = createMockRes()
      await reviewsHubGet(
        {
          query: { limit: "500" },
          headers: {},
          scope: { resolve: () => ({}) },
        } as never,
        hubRes400 as never
      )
      expect(hubRes400.getState().statusCode).toBe(400)

      const prodRes400 = createMockRes()
      await productReviewsGet(
        {
          params: { handle: prodHandle },
          query: { limit: "500" },
          headers: {},
          scope: { resolve: () => ({}) },
        } as never,
        prodRes400 as never
      )
      expect(prodRes400.getState().statusCode).toBe(400)

      // --- Item 16 (N09, N10): 4 approved photos + 8 pending photos -> total MUST be 4 (not 12!) ---
      const approvedRevId = insertedReviewIds[0]
      const pendingRevId = uid("rev")
      insertedReviewIds.push(pendingRevId)
      await pg.raw(
        `insert into "pod_review" (
           "id", "product_id", "product_handle", "order_id", "order_line_id",
           "author_name", "author_email", "rating", "title", "body",
           "photos", "has_photos", "verified", "provenance", "status", "is_demo",
           "created_at", "updated_at"
         ) values (?, ?, ?, 'ord_p', ?, 'Pending', 'p@example.com', 5, 'Pending rev', 'Pending body text', '{"items":[]}'::jsonb, true, true, 'verified_order', 'pending', false, now(), now())`,
        [pendingRevId, prodId, prodHandle, uid("ordli")]
      )
      for (let i = 0; i < 4; i += 1) {
        await pg.raw(
          `insert into "pod_review_photo" ("id", "review_id", "product_id", "url", "is_demo", "created_at", "updated_at")
           values (?, ?, ?, ?, false, now(), now())`,
          [uid("rph"), approvedRevId, prodId, `/api/uploads/approved_${i}`]
        )
      }
      for (let i = 0; i < 8; i += 1) {
        await pg.raw(
          `insert into "pod_review_photo" ("id", "review_id", "product_id", "url", "is_demo", "created_at", "updated_at")
           values (?, ?, ?, ?, false, now(), now())`,
          [uid("rph"), pendingRevId, prodId, `/api/uploads/pending_${i}`]
        )
      }

      const gallery = await svc.listProductPhotosBounded(prodId, { limit: 12, includeDemo: false, pg })
      expect(gallery.total).toBe(4)
      expect(gallery.photos).toHaveLength(4)

      // N10: Product reviews route resolves product from URL handle; gallery & topics stay constant
      // even when filtering by a non-matching topic OR requesting out-of-range page 99!
      const routeScope = {
        resolve(key: string) {
          if (key === ContainerRegistrationKeys.PG_CONNECTION) return pg
          if (key === ContainerRegistrationKeys.QUERY) {
            return {
              async graph() {
                return { data: [{ id: prodId, handle: prodHandle }] }
              },
            }
          }
          if (key === REVIEWS_MODULE) {
            return Object.assign(Object.create(ReviewsModuleService.prototype), {
              async listReviewAggregates() {
                return []
              },
              async listReviews() {
                return []
              },
              async countHelpfulVotesByReviewIds() {
                return new Map()
              },
            })
          }
          return {}
        },
      }

      const resPage1 = createMockRes()
      await productReviewsGet(
        { params: { handle: prodHandle }, query: { page: "1", limit: "5" }, scope: routeScope } as never,
        resPage1 as never
      )
      const body1 = resPage1.getState().body as {
        total_photos: number
        all_photos: unknown[]
        topics: unknown[]
        reviews: unknown[]
      }

      const resEmptyTopic = createMockRes()
      await productReviewsGet(
        {
          params: { handle: prodHandle },
          query: { page: "1", limit: "5", topic: "nonexistent-topic-xyz" },
          scope: routeScope,
        } as never,
        resEmptyTopic as never
      )
      const bodyEmptyTopic = resEmptyTopic.getState().body as typeof body1

      const resPage99 = createMockRes()
      await productReviewsGet(
        { params: { handle: prodHandle }, query: { page: "99", limit: "5" }, scope: routeScope } as never,
        resPage99 as never
      )
      const bodyPage99 = resPage99.getState().body as typeof body1

      expect(body1.total_photos).toBe(4)
      expect(bodyEmptyTopic.reviews).toHaveLength(0)
      expect(bodyEmptyTopic.total_photos).toBe(4)
      expect(bodyEmptyTopic.all_photos).toEqual(body1.all_photos)
      expect(bodyEmptyTopic.topics).toEqual(body1.topics)
      expect(bodyPage99.reviews).toHaveLength(0)
      expect(bodyPage99.total_photos).toBe(4)
      expect(bodyPage99.all_photos).toEqual(body1.all_photos)
      expect(bodyPage99.topics).toEqual(body1.topics)

      // --- Item 15 (N08, N12): SQL GROUP BY over >500 aggregates + transactional counter deltas ---
      const testType = `t14type_${randomBytes(3).toString("hex")}`
      // Insert 550 synthetic product aggregate rows (exceeding old take: 500 cap!)
      for (let i = 0; i < 550; i += 1) {
        const bPid = `t14bulk_${randomBytes(4).toString("hex")}_${i}`
        bulkAggProductIds.push(bPid)
        await pg.raw(
          `insert into "pod_review_aggregate" (
             "id", "scope_key", "product_id", "product_handle", "product_type", "template_name",
             "verified_count", "verified_rating_sum", "verified_s5",
             "real_count", "real_rating_sum", "real_s5",
             "created_at", "updated_at"
           ) values (?, ?, ?, ?, ?, 'T14 Bulk Type', 1, 5, 1, 1, 5, 1, now(), now())`,
          [uid("ragg"), `product:${bPid}`, bPid, `handle-${bPid}`, testType]
        )
      }

      const byType = await svc.listProductTypeAggregatesSql(pg, { includeDemo: false })
      const testTypeEntry = byType.find((t) => t.product_type === testType)
      expect(testTypeEntry).toBeDefined()
      expect(testTypeEntry?.count).toBe(550)
      expect(testTypeEntry?.average).toBe(5)

      const siteBeforeMod = await svc.getSiteAggregateBreakdown({ includeDemo: false, pg })
      expect(siteBeforeMod.real.count).toBeGreaterThanOrEqual(550)

      // Moderate the pending review to approved in ONE transaction -> product aggregate increments by +1 (counter delta!)
      await pg.transaction(async (trx) => {
        const txManager = {
          getConnection: () => ({
            execute: async (sql: string, params?: unknown[]) => (await trx.raw(sql, params)).rows || [],
          }),
        }
        await svc.moderateReviewAtomic(
          {
            id: pendingRevId,
            status: "approved",
            moderation_note: "Looks good",
            product_type: testType,
            template_name: "T14 Bulk Type",
          },
          { transactionManager: txManager } as never
        )
      })

      const aggAfterApprove = (
        await pg.raw(
          `select "verified_count", "real_count", "real_rating_sum", "real_s5"
           from "pod_review_aggregate" where "scope_key" = ?`,
          [`product:${prodId}`]
        )
      ).rows?.[0]
      expect(Number(aggAfterApprove?.verified_count)).toBe(1)
      expect(Number(aggAfterApprove?.real_count)).toBe(1)
      expect(Number(aggAfterApprove?.real_rating_sum)).toBe(5)
      expect(Number(aggAfterApprove?.real_s5)).toBe(1)

      const siteAfterApprove = await svc.getSiteAggregateBreakdown({ includeDemo: false, pg })
      expect(siteAfterApprove.real.count).toBe(siteBeforeMod.real.count + 1)

      // Now reject it -> counter delta decrements cleanly back to 0!
      await pg.transaction(async (trx) => {
        const txManager = {
          getConnection: () => ({
            execute: async (sql: string, params?: unknown[]) => (await trx.raw(sql, params)).rows || [],
          }),
        }
        await svc.moderateReviewAtomic(
          {
            id: pendingRevId,
            status: "rejected",
            moderation_note: "Reverted",
          },
          { transactionManager: txManager } as never
        )
      })
      const aggAfterReject = (
        await pg.raw(
          `select "verified_count", "real_count" from "pod_review_aggregate" where "scope_key" = ?`,
          [`product:${prodId}`]
        )
      ).rows?.[0]
      expect(Number(aggAfterReject?.verified_count)).toBe(0)
      expect(Number(aggAfterReject?.real_count)).toBe(0)
    } finally {
      await pg.raw(`delete from "pod_review_topic" where "review_id" = any(?)`, [insertedReviewIds])
      await pg.raw(`delete from "pod_review_photo" where "product_id" = ?`, [prodId])
      await pg.raw(`delete from "pod_review" where "id" = any(?)`, [insertedReviewIds])
      await pg.raw(`delete from "pod_review_aggregate" where "product_id" = ?`, [prodId])
      if (bulkAggProductIds.length > 0) {
        await pg.raw(`delete from "pod_review_aggregate" where "product_id" = any(?)`, [
          bulkAggProductIds,
        ])
      }
    }
  }, 30_000)
})
