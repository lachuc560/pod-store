import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { IFileModuleService } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { randomBytes } from "node:crypto"
import { readFileSync, unlinkSync } from "node:fs"
import sharp from "sharp"
import {
  computeTemplatePrintRequirement,
  type PodTemplateRecord,
} from "../../../../../lib/admin-catalog"
import { listAllPaged } from "../../../../../lib/pagination"
import {
  PrintArtMissingError,
  validatePrintArtPngBuffer,
} from "../../../../../modules/fulfil/print-builder"
import { POD_MODULE } from "../../../../../modules/pod"
import type PodModuleService from "../../../../../modules/pod/service"

interface UploadedMultipartFile {
  path?: string
  originalname?: string
  mimetype?: string
  size?: number
}

const ALLOWED_MOCKUP_FORMATS = new Set(["jpeg", "png", "webp"])
const MAX_MOCKUP_BYTES = 10 * 1024 * 1024

function normalizePublicFileUrl(url: string, id: string): string {
  const raw = String(url || "").trim()
  if (!raw) return `/static/${id}`
  try {
    const parsed = new URL(raw)
    if (parsed.pathname.startsWith("/static/")) {
      return parsed.pathname
    }
    return raw
  } catch {
    return raw.startsWith("/") ? raw : `/static/${id}`
  }
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const uploadedFile = (req as unknown as { file?: UploadedMultipartFile }).file
  const tempPath = uploadedFile?.path
  try {
    if (!uploadedFile || !tempPath) {
      res.status(400).json({ error: "No image file uploaded." })
      return
    }

    const kindRaw = String(req.query?.kind || (req.body as Record<string, unknown>)?.kind || "mockup").trim()
    const kind = kindRaw === "print_art" ? "print_art" : "mockup"
    const templateHandle = String(
      req.query?.template_handle || (req.body as Record<string, unknown>)?.template_handle || ""
    ).trim()

    const buffer = readFileSync(tempPath)
    const fileService = req.scope.resolve(Modules.FILE) as IFileModuleService

    if (kind === "mockup") {
      if (buffer.length > MAX_MOCKUP_BYTES) {
        res.status(413).json({ error: "Mockup image must be 10 MB or smaller." })
        return
      }
      const meta = await sharp(buffer).metadata().catch(() => null)
      if (!meta || !meta.format || !ALLOWED_MOCKUP_FORMATS.has(meta.format)) {
        res.status(400).json({ error: "Mockup image must be a valid JPEG, PNG, or WebP file." })
        return
      }
      const ext = meta.format === "jpeg" ? "jpg" : meta.format
      const mimeType =
        meta.format === "jpeg" ? "image/jpeg" : meta.format === "webp" ? "image/webp" : "image/png"
      const filename = `catalog-mockup-${Date.now()}-${randomBytes(6).toString("hex")}.${ext}`

      const created = await fileService.createFiles({
        filename,
        mimeType,
        content: buffer.toString("base64"),
        access: "public",
      })
      const url = normalizePublicFileUrl(created.url, created.id)
      res.status(201).json({
        kind: "mockup",
        url,
        id: created.id,
        width: meta.width ?? null,
        height: meta.height ?? null,
        format: meta.format,
      })
      return
    }

    let minWidthPx = 500
    let minHeightPx = 500
    let strictAspect = false

    if (templateHandle) {
      const podService = req.scope.resolve(POD_MODULE) as PodModuleService
      const templates = (await listAllPaged((skip, take) =>
        podService.listPodTemplates({ handle: templateHandle }, { skip, take })
      )) as unknown as PodTemplateRecord[]
      const tpl = templates[0]
      if (!tpl) {
        res.status(400).json({ error: `Unknown template "${templateHandle}".` })
        return
      }
      const reqDim = computeTemplatePrintRequirement(tpl)
      if (reqDim) {
        minWidthPx = reqDim.widthPx
        minHeightPx = reqDim.heightPx
        strictAspect = true
      }
    }

    let verifiedWidth = 0
    let verifiedHeight = 0
    try {
      if (strictAspect) {
        const verified = await validatePrintArtPngBuffer(
          buffer,
          uploadedFile.originalname || "print.png",
          minWidthPx,
          minHeightPx
        )
        verifiedWidth = verified.width
        verifiedHeight = verified.height
      } else {
        const meta = await sharp(buffer).metadata().catch(() => null)
        if (!meta || meta.format !== "png" || !meta.hasAlpha) {
          throw new PrintArtMissingError("Print file must be a PNG with transparency (alpha channel).")
        }
        if (!meta.width || !meta.height || meta.width < minWidthPx || meta.height < minHeightPx) {
          throw new PrintArtMissingError(
            `Print file (${meta.width ?? 0}x${meta.height ?? 0}px) must be at least ${minWidthPx}x${minHeightPx}px.`
          )
        }
        verifiedWidth = meta.width
        verifiedHeight = meta.height
      }
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Invalid 300 DPI PNG print file.",
      })
      return
    }

    const filename = `catalog-print-${Date.now()}-${randomBytes(6).toString("hex")}.png`
    const created = await fileService.createFiles({
      filename,
      mimeType: "image/png",
      content: buffer.toString("base64"),
      access: "private",
    })

    res.status(201).json({
      kind: "print_art",
      storage_key: `storage:${created.id}`,
      id: created.id,
      width: verifiedWidth,
      height: verifiedHeight,
      has_alpha: true,
      template_handle: templateHandle || null,
    })
  } finally {
    if (tempPath) {
      try {
        unlinkSync(tempPath)
      } catch {
        // best-effort temp cleanup
      }
    }
  }
}
