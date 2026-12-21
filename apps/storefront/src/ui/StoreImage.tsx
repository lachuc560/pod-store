import type { ImgHTMLAttributes } from "react"

export interface StoreImageProps
  extends Omit<ImgHTMLAttributes<HTMLImageElement>, "width" | "height" | "alt" | "src"> {
  src: string
  alt: string
  width: number
  height: number
  priority?: boolean
}

const IMAGE_WIDTH_BUCKETS = [160, 320, 640, 1080]
const LOCAL_RASTER_RE = /^\/img\/.+\.(?:jpe?g|png|webp)$/i

function buildResponsiveLocalImage(src: string, width: number) {
  if (!LOCAL_RASTER_RE.test(src) || src.includes("?")) {
    return { src, srcSet: undefined as string | undefined }
  }
  const maxTarget = Math.min(1280, Math.max(160, Math.ceil(width * 2)))
  const minTarget = Math.min(width, 160)
  const candidates = IMAGE_WIDTH_BUCKETS.filter((w) => w >= minTarget && w <= maxTarget)
  if (candidates.length === 0) {
    candidates.push(IMAGE_WIDTH_BUCKETS[0])
  }
  const defaultBucket =
    IMAGE_WIDTH_BUCKETS.find((w) => w >= width) ?? IMAGE_WIDTH_BUCKETS[IMAGE_WIDTH_BUCKETS.length - 1]
  const srcSet = candidates.map((w) => `${src}?w=${w} ${w}w`).join(", ")
  return {
    src: `${src}?w=${defaultBucket}`,
    srcSet,
  }
}

export function StoreImage({
  src,
  alt,
  width,
  height,
  priority = false,
  loading,
  decoding,
  sizes,
  srcSet,
  ...rest
}: StoreImageProps) {
  const responsive = srcSet ? { src, srcSet } : buildResponsiveLocalImage(src, width)
  const resolvedSizes =
    sizes ?? (responsive.srcSet ? `(max-width: 768px) 100vw, ${width}px` : undefined)

  return (
    // eslint-disable-next-line @next/next/no-img-element -- single shared image primitive enforcing explicit dimensions, responsive srcset, and AVIF/WebP negotiation
    <img
      src={responsive.src}
      srcSet={responsive.srcSet}
      sizes={resolvedSizes}
      alt={alt}
      width={width}
      height={height}
      loading={loading ?? (priority ? "eager" : "lazy")}
      fetchPriority={priority ? "high" : undefined}
      decoding={decoding ?? (priority ? "sync" : "async")}
      {...rest}
    />
  )
}
