export interface FileProviderConfigEntry {
  resolve: string
  id: string
  options: Record<string, unknown>
}

export type StorageProviderKind = "local" | "s3"

function nonEmpty(value: string | undefined): string {
  return typeof value === "string" ? value.trim() : ""
}

export function resolveStorageProviderKind(
  env: Record<string, string | undefined> = process.env
): StorageProviderKind {
  const explicit = nonEmpty(env.STORAGE_PROVIDER).toLowerCase()
  if (explicit === "s3") return "s3"
  if (explicit === "local") return "local"
  if (explicit) {
    throw new Error(
      `Unsupported STORAGE_PROVIDER="${explicit}". Expected "local" or "s3".`
    )
  }
  return nonEmpty(env.S3_BUCKET) ? "s3" : "local"
}

function buildS3FileUrl(env: Record<string, string | undefined>, bucket: string, region: string): string {
  const explicit = nonEmpty(env.S3_FILE_URL)
  if (explicit) return explicit.replace(/\/+$/, "")

  const endpoint = nonEmpty(env.S3_ENDPOINT)
  if (endpoint) {
    return `${endpoint.replace(/\/+$/, "")}/${bucket}`
  }

  return `https://${bucket}.s3.${region}.amazonaws.com`
}

/**
 * Builds the Medusa File Module `providers` list from environment variables.
 * - Development default: local disk (`@medusajs/medusa/file-local`).
 * - S3-compatible mode (`STORAGE_PROVIDER=s3` or `S3_BUCKET` set): `@medusajs/medusa/file-s3`
 *   for public product images and private customer uploads / print files.
 */
export function buildFileProvidersConfig(
  env: Record<string, string | undefined> = process.env
): FileProviderConfigEntry[] {
  const kind = resolveStorageProviderKind(env)

  if (kind === "s3") {
    const bucket = nonEmpty(env.S3_BUCKET)
    const region = nonEmpty(env.S3_REGION)
    const authMethod = nonEmpty(env.S3_AUTH_METHOD).toLowerCase() === "s3-iam-role"
      ? "s3-iam-role"
      : "access-key"
    const accessKeyId = nonEmpty(env.S3_ACCESS_KEY_ID)
    const secretAccessKey = nonEmpty(env.S3_SECRET_ACCESS_KEY)

    const missing: string[] = []
    if (!bucket) missing.push("S3_BUCKET")
    if (!region) missing.push("S3_REGION")
    if (authMethod === "access-key") {
      if (!accessKeyId) missing.push("S3_ACCESS_KEY_ID")
      if (!secretAccessKey) missing.push("S3_SECRET_ACCESS_KEY")
    }
    if (missing.length > 0) {
      throw new Error(
        `S3 file storage is enabled but missing required environment variables: ${missing.join(", ")}`
      )
    }

    const endpoint = nonEmpty(env.S3_ENDPOINT)
    const prefix = nonEmpty(env.S3_PREFIX)
    if (prefix.includes("/")) {
      // Signed print-asset links and /fulfil/assets only accept keys without "/" (no path
      // traversal). Refuse at start-up instead of failing on the first print file.
      throw new Error(
        "S3_PREFIX must not contain '/'. Use a plain prefix such as 'podstore-' or leave it blank."
      )
    }
    const forcePathStyle = nonEmpty(env.S3_FORCE_PATH_STYLE).toLowerCase() === "true"
    const disableAcl = nonEmpty(env.S3_DISABLE_ACL).toLowerCase() === "true"
    const cacheControl = nonEmpty(env.S3_CACHE_CONTROL) || "public, max-age=31536000, immutable"
    const downloadDuration = Number.parseInt(nonEmpty(env.S3_DOWNLOAD_DURATION_SEC), 10)

    const options: Record<string, unknown> = {
      file_url: buildS3FileUrl(env, bucket, region),
      region,
      bucket,
      authentication_method: authMethod,
      cache_control: cacheControl,
      ...(authMethod === "access-key"
        ? {
            access_key_id: accessKeyId,
            secret_access_key: secretAccessKey,
          }
        : {}),
      ...(endpoint ? { endpoint } : {}),
      ...(prefix ? { prefix } : {}),
      ...(forcePathStyle ? { additional_client_config: { forcePathStyle: true } } : {}),
      ...(disableAcl ? { acl: false } : {}),
      ...(Number.isFinite(downloadDuration) && downloadDuration > 0
        ? { download_file_duration: downloadDuration }
        : {}),
    }

    return [
      {
        resolve: "@medusajs/medusa/file-s3",
        id: "s3",
        options,
      },
    ]
  }

  const uploadDir = nonEmpty(env.LOCAL_UPLOAD_DIR) || "uploads"
  const privateDataRoot = nonEmpty(env.PRIVATE_DATA_ROOT)
  const privateUploadDir =
    nonEmpty(env.LOCAL_PRIVATE_UPLOAD_DIR) ||
    (privateDataRoot ? `${privateDataRoot.replace(/\/+$/, "")}/uploads` : "uploads/private")
  const backendUrl = nonEmpty(env.MEDUSA_BACKEND_URL)
    ? `${nonEmpty(env.MEDUSA_BACKEND_URL).replace(/\/+$/, "")}/static`
    : "http://localhost:59000/static"

  return [
    {
      resolve: "@medusajs/medusa/file-local",
      id: "local",
      options: {
        upload_dir: uploadDir,
        private_upload_dir: privateUploadDir,
        backend_url: backendUrl,
      },
    },
  ]
}

export function describeFileStorageMode(
  env: Record<string, string | undefined> = process.env
): { provider: StorageProviderKind; bucket?: string; endpoint?: string } {
  const kind = resolveStorageProviderKind(env)
  if (kind === "s3") {
    return {
      provider: "s3",
      bucket: nonEmpty(env.S3_BUCKET) || undefined,
      endpoint: nonEmpty(env.S3_ENDPOINT) || undefined,
    }
  }
  return { provider: "local" }
}
