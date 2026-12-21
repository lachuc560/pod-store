import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { readFileSync } from "node:fs"
import { extname, resolve } from "node:path"
import { resolveContainedPrivateAssetPath } from "../../../modules/fulfil/signed-assets"

const MIME_BY_EXT: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
}

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const key = String(req.params?.key || "").trim()
  const mime = MIME_BY_EXT[extname(key).toLowerCase()]
  if (!mime) {
    res.status(404).json({ error: "Asset not found." })
    return
  }

  const uploadDir = resolve(
    process.cwd(),
    (process.env.LOCAL_UPLOAD_DIR || "uploads").trim() || "uploads"
  )
  const contained = resolveContainedPrivateAssetPath(uploadDir, key)
  if (!contained.ok) {
    res.status(404).json({ error: "Asset not found." })
    return
  }

  const buf = readFileSync(contained.filePath)
  res.setHeader("Content-Type", mime)
  res.setHeader("X-Content-Type-Options", "nosniff")
  res.setHeader("Cache-Control", "public, max-age=31536000, immutable")
  res.status(200).send(buf)
}
