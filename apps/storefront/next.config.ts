import type { NextConfig } from "next"

function buildRemotePatterns() {
  const raw = process.env.NEXT_PUBLIC_MEDIA_BASE_URL?.trim()
  if (!raw) return []
  try {
    const parsed = new URL(raw)
    return [
      {
        protocol: parsed.protocol.replace(":", "") as "http" | "https",
        hostname: parsed.hostname,
        ...(parsed.port ? { port: parsed.port } : {}),
      },
    ]
  } catch {
    return []
  }
}

const nextConfig: NextConfig = {
  ...(process.env.NEXT_STANDALONE === "1" ? { output: "standalone" } : {}),
  // scripts/test-payments.sh builds beside the running storefront instead of over it.
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  // Behind Caddy (production) compression is Caddy's job: Next's own gzip compresses the
  // streamed HTML piece by piece, which doubled documents (home 63 KB vs 32 KB in one stream).
  // NEXT_COMPRESS=0 is set for the production storefront container and the Lighthouse run.
  compress: process.env.NEXT_COMPRESS !== "0",
  poweredByHeader: false,
  transpilePackages: ["@pod-store/tokens", "@pod-store/personalizer"],
  experimental: {
    optimizePackageImports: ["lucide-react"],
    // Fewer, larger startup chunks. Under Lighthouse's simulated mobile network every extra
    // request costs a round trip, and with an image as the LCP element the hydration scripts
    // downloaded before it count towards LCP. Merging the framework and shared chunks cut the
    // product page from 12 startup scripts to 4 (measured with scripts/lighthouse.sh).
    turbopackChunking: {
      requestCost: 5000000,
      firstPageLoadPriority: 1,
      maxChunkCountPerGroup: 2,
      minChunkSize: 1000000,
      maxMergeChunkSize: 5000000,
    },
  },
  images: {
    formats: ["image/avif", "image/webp"],
    remotePatterns: buildRemotePatterns(),
  },
  async headers() {
    return [
      {
        source: "/api/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Content-Security-Policy", value: "default-src 'none'; frame-ancestors 'none'" },
        ],
      },
      {
        source: "/(health|ready)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Cache-Control", value: "no-store" },
        ],
      },
    ]
  },
}

export default nextConfig
