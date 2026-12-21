import { resolveStoreUrl } from "./store-url"
import { signUploadUrl } from "./upload-security"

/**
 * Stored image paths are storefront paths, which do not exist on the admin's own origin.
 * Shopper uploads get a signed admin link; everything else points at the storefront.
 */
export function adminImageUrl(path: string): string {
  const uploadId = /^\/(?:api|store\/pod)\/uploads\/([a-zA-Z0-9_-]{8,100})(?:\?.*)?$/.exec(path)?.[1]
  if (uploadId) return `/admin/pod/uploads/${uploadId}/content?${signUploadUrl(uploadId).query}`
  return path.startsWith("/") && !path.startsWith("//")
    ? `${resolveStoreUrl()}${path}`
    : path
}

/** Rewrites the image links inside a preview SVG the same way. */
export function adminPreviewSvg(svg: string): string {
  return svg.replace(/(<image\b[^>]*?\shref=")([^"]+)(")/g, (_m, open: string, href: string, close: string) => {
    const url = adminImageUrl(href.replace(/&amp;/g, "&"))
    return `${open}${url.replace(/&/g, "&amp;")}${close}`
  })
}
