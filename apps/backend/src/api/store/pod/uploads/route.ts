import { randomBytes } from "node:crypto"
import { readFile, unlink } from "node:fs/promises"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { IFileModuleService } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_PIXELS } from "@pod-store/personalizer"
import sharp from "sharp"
import { clientIp } from "../../../../lib/client-ip"
import {
  buildOwnerCookieHeader,
  checkAndRecordOwnerRateLimit,
  DecodeCapacityError,
  detectImageMagicBytes,
  extractOwnerTokenFromHeaders,
  generateOwnerToken,
  isSecureRequest,
  isValidSubmissionKey,
  normalizeUploadPurpose,
  signUploadUrl,
  withAddressUploadSlot,
  withDecodeSlot,
  type UploadPurpose,
} from "../../../../lib/upload-security"
import { POD_MODULE } from "../../../../modules/pod"
import type PodModuleService from "../../../../modules/pod/service"
import { REVIEWS_MODULE } from "../../../../modules/reviews"
import type ReviewsModuleService from "../../../../modules/reviews/service"
import { verifyReviewToken } from "../../../../modules/reviews/signed-link"

const MAX_DIMENSION = 12000
const OUTPUT_MAX_SIDE = 4096
const ALLOWED_SHARP_FORMATS = new Set(["jpeg", "png", "webp", "heif"])

export interface UploadedMultipartFile {
  buffer?: Buffer
  path?: string
  mimetype: string
  originalname: string
  size: number
}

export interface ReencodedPhoto {
  buffer: Buffer
  mimeType: "image/png" | "image/jpeg"
  ext: "png" | "jpg"
  width: number
  height: number
}

export class PhotoUploadError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/**
 * Validate image strictly by binary magic bytes (never trusting declared MIME type),
 * enforce byte and pixel/dimension caps, and re-encode via sharp stripping all EXIF metadata.
 */
export async function validateAndReencodePhoto(
  buffer: Buffer,
  _declaredMime?: string
): Promise<ReencodedPhoto> {
  if (!buffer || buffer.length === 0) {
    throw new PhotoUploadError(400, "An image file is required.")
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw new PhotoUploadError(413, "Image exceeds the 20 MB upload limit.")
  }

  // Strictly check binary magic bytes — declared MIME / extension is never trusted
  const magicFormat = detectImageMagicBytes(buffer)
  if (!magicFormat) {
    throw new PhotoUploadError(
      400,
      "Unsupported file content. Upload a valid JPG, PNG, WebP, or HEIC image."
    )
  }

  return withDecodeSlot(async () => {
    let meta: sharp.Metadata
    try {
      meta = await sharp(buffer, {
        animated: true,
        limitInputPixels: MAX_UPLOAD_PIXELS,
      }).metadata()
    } catch {
      throw new PhotoUploadError(
        400,
        "Could not decode image or image exceeds the 60 megapixel limit."
      )
    }

    if (!meta.format || !ALLOWED_SHARP_FORMATS.has(meta.format)) {
      throw new PhotoUploadError(400, "Unsupported image format. Upload a JPG, PNG, or WebP photo.")
    }

    if (typeof meta.pages === "number" && meta.pages > 1) {
      throw new PhotoUploadError(400, "Animated and multi-frame images are not supported.")
    }

    const origW = meta.width ?? 0
    const origH = meta.height ?? 0
    if (
      origW < 1 ||
      origH < 1 ||
      origW > MAX_DIMENSION ||
      origH > MAX_DIMENSION ||
      origW * origH > MAX_UPLOAD_PIXELS
    ) {
      throw new PhotoUploadError(400, "Image exceeds the 60 megapixel or dimension limit.")
    }

    // Re-encode through sharp: auto-rotate from EXIF, strip all EXIF/metadata, cap dimensions.
    const pipeline = sharp(buffer, { limitInputPixels: MAX_UPLOAD_PIXELS })
      .rotate()
      .resize({
        width: OUTPUT_MAX_SIDE,
        height: OUTPUT_MAX_SIDE,
        fit: "inside",
        withoutEnlargement: true,
      })

    const keepAlpha = Boolean(meta.hasAlpha) && meta.format !== "jpeg"
    let outBuffer: Buffer
    let mimeType: "image/png" | "image/jpeg"
    let ext: "png" | "jpg"

    if (keepAlpha) {
      outBuffer = await pipeline.png({ compressionLevel: 8 }).toBuffer()
      mimeType = "image/png"
      ext = "png"
    } else {
      outBuffer = await pipeline.jpeg({ quality: 90, mozjpeg: true }).toBuffer()
      mimeType = "image/jpeg"
      ext = "jpg"
    }

    const outMeta = await sharp(outBuffer, { limitInputPixels: MAX_UPLOAD_PIXELS }).metadata()
    return {
      buffer: outBuffer,
      mimeType,
      ext,
      width: outMeta.width ?? origW,
      height: outMeta.height ?? origH,
    }
  })
}

async function countRecentUploadsForOwner(
  podService: PodModuleService,
  ownerToken: string,
  nowMs = Date.now()
): Promise<number> {
  const cutoffMs = nowMs - 60 * 60 * 1000
  const rows = await podService.listPodUploads({ owner_token: ownerToken }, { take: 100 })
  let count = 0
  for (const r of rows) {
    const ts =
      r.created_at instanceof Date
        ? r.created_at.getTime()
        : typeof r.created_at === "string"
          ? Date.parse(r.created_at)
          : 0
    if (ts >= cutoffMs) count += 1
  }
  return count
}

async function resolvePurposeAndOwnerKey(
  req: MedusaRequest,
  ownerToken: string
): Promise<{ ok: true; purpose: UploadPurpose; ownerKey: string } | { ok: false; status: number; error: string }> {
  const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>
  const rawPurpose =
    body.purpose ??
    (typeof req.headers["x-upload-purpose"] === "string" ? req.headers["x-upload-purpose"] : undefined) ??
    (typeof req.query?.purpose === "string" ? req.query.purpose : undefined)

  const purpose = normalizeUploadPurpose(rawPurpose)
  if (!purpose) {
    return {
      ok: false,
      status: 400,
      error: 'Invalid upload purpose. Expected "personalisation", "review", or "support".',
    }
  }

  if (purpose === "review") {
    const rawReviewToken =
      (typeof body.review_token === "string" ? body.review_token.trim() : "") ||
      (typeof req.headers["x-review-token"] === "string" ? req.headers["x-review-token"].trim() : "")
    if (!rawReviewToken) {
      return {
        ok: false,
        status: 403,
        error: "A valid review link token is required to upload review photos.",
      }
    }
    const verified = verifyReviewToken(rawReviewToken)
    if (!verified.ok) {
      return {
        ok: false,
        status: verified.reason === "expired" ? 410 : 403,
        error: "Your review link is invalid or has expired.",
      }
    }
    const reviewsService = req.scope.resolve<ReviewsModuleService>(REVIEWS_MODULE)
    const invites = await reviewsService.listReviewInvites(
      { id: verified.payload.invite_id, token_hash: verified.tokenHash },
      { take: 1 }
    )
    const invite = invites[0]
    if (!invite || invite.used_at || new Date(invite.expires_at).getTime() <= Date.now()) {
      return {
        ok: false,
        status: 403,
        error: "This review invitation is no longer active.",
      }
    }
    return { ok: true, purpose: "review", ownerKey: invite.id }
  }

  if (purpose === "support") {
    const rawSubKey =
      (typeof body.submission_key === "string" ? body.submission_key.trim() : "") ||
      (typeof req.headers["x-support-submission-key"] === "string"
        ? req.headers["x-support-submission-key"].trim()
        : "")
    if (!isValidSubmissionKey(rawSubKey)) {
      return {
        ok: false,
        status: 400,
        error: "A valid support submission_key is required for support attachments.",
      }
    }
    return { ok: true, purpose: "support", ownerKey: rawSubKey }
  }

  // personalisation: bound to session upload owner token (or cart_id if validated)
  return { ok: true, purpose: "personalisation", ownerKey: ownerToken }
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const file = (req as MedusaRequest & { file?: UploadedMultipartFile }).file
  const tempPath = file?.path

  try {
    if (!file || (!Buffer.isBuffer(file.buffer) && !file.path)) {
      res.status(400).json({ error: "No image file provided." })
      return
    }

    let ownerToken = extractOwnerTokenFromHeaders(req.headers)
    let issuedNewOwner = false
    if (!ownerToken) {
      ownerToken = generateOwnerToken()
      issuedNewOwner = true
    }

    const scopeResolution = await resolvePurposeAndOwnerKey(req, ownerToken)
    if (!scopeResolution.ok) {
      res.status(scopeResolution.status).json({ error: scopeResolution.error })
      return
    }

    const podService = req.scope.resolve<PodModuleService>(POD_MODULE)

    let dbRecentCount = 0
    try {
      dbRecentCount = await countRecentUploadsForOwner(podService, ownerToken)
    } catch {
      dbRecentCount = 0
    }

    if (!checkAndRecordOwnerRateLimit(ownerToken, dbRecentCount)) {
      res.status(429).json({
        error: "Upload limit reached. You can upload up to 20 photos per hour.",
      })
      return
    }

    const ip = clientIp(req)
    const rawBuffer = Buffer.isBuffer(file.buffer)
      ? file.buffer
      : await readFile(file.path!)

    let processed: ReencodedPhoto
    try {
      processed = await withAddressUploadSlot(ip, () =>
        validateAndReencodePhoto(rawBuffer, file.mimetype)
      )
    } catch (err) {
      if (err instanceof PhotoUploadError || err instanceof DecodeCapacityError) {
        res.status(err.status).json({ error: err.message })
        return
      }
      res.status(400).json({ error: "Image could not be processed." })
      return
    }

    const key = `pod-upload-${scopeResolution.purpose}-${randomBytes(24).toString("hex")}.${processed.ext}`
    try {
      const fileModuleService = req.scope.resolve<IFileModuleService>(Modules.FILE)
      const createdFiles = await fileModuleService.createFiles([
        {
          filename: key,
          mimeType: processed.mimeType,
          content: processed.buffer.toString("base64"),
          access: "private",
        },
      ])
      const saved = createdFiles[0]
      if (!saved?.id) {
        res.status(500).json({ error: "Could not store uploaded photo." })
        return
      }

      let uploadRow
      try {
        uploadRow = await podService.createPodUploads({
          storage_key: saved.id,
          byte_size: processed.buffer.length,
          width: processed.width,
          height: processed.height,
          content_type: processed.mimeType,
          owner_token: ownerToken,
          status: "ready",
          purpose: scopeResolution.purpose,
          owner_key: scopeResolution.ownerKey,
          attached_cart_id: null,
          attached_order_id: null,
          attached_entity_type: null,
          attached_entity_id: null,
        })
      } catch (dbErr) {
        // Compensate: remove the stored file if writing the upload metadata row fails (N13)
        await fileModuleService.deleteFiles([saved.id]).catch(() => {})
        throw dbErr
      }

      if (issuedNewOwner) {
        res.setHeader(
          "Set-Cookie",
          buildOwnerCookieHeader(ownerToken, isSecureRequest(req.headers))
        )
      }

      const signed = signUploadUrl(uploadRow.id)
      res.setHeader("Cache-Control", "no-store")
      res.status(201).json({
        id: uploadRow.id,
        purpose: scopeResolution.purpose,
        url: `/store/pod/uploads/${encodeURIComponent(uploadRow.id)}`,
        signed_url: `/store/pod/uploads/${encodeURIComponent(uploadRow.id)}?${signed.query}`,
        mime_type: processed.mimeType,
        width: processed.width,
        height: processed.height,
        size: processed.buffer.length,
      })
    } catch {
      res.status(500).json({ error: "Could not store uploaded photo." })
    }
  } finally {
    if (tempPath) {
      await unlink(tempPath).catch(() => {})
    }
  }
}
