export const CUTOUT_MAX_SIDE = 2400

/**
 * Makes a plain studio/wall/sky background of an RGBA pixel buffer transparent in place.
 * Returns false (leaving pixels untouched) when the edge of the image is not one plain colour
 * or when too little / too much would be removed.
 */
export function cutBackground(px: Uint8ClampedArray, w: number, h: number): boolean {
  if (w < 4 || h < 4 || px.length < w * h * 4) return false

  const GLOBAL = 64 * 64
  const LOCAL = 22 * 22
  const edge: number[] = []
  for (let x = 0; x < w; x += 1) {
    edge.push(x, (h - 1) * w + x)
  }
  for (let y = 1; y < h - 1; y += 1) {
    edge.push(y * w, y * w + w - 1)
  }

  const step = Math.max(1, Math.floor(edge.length / 2000))
  const ch: [number[], number[], number[]] = [[], [], []]
  for (let i = 0; i < edge.length; i += step) {
    for (let c = 0; c < 3; c += 1) {
      ch[c].push(px[edge[i] * 4 + c])
    }
  }
  const ref = ch.map((list) => list.sort((a, b) => a - b)[list.length >> 1])

  const near = (i: number): boolean => {
    const o = i * 4
    const r = px[o] - ref[0]
    const g = px[o + 1] - ref[1]
    const b = px[o + 2] - ref[2]
    return r * r + g * g + b * b <= GLOBAL
  }

  const seeds = edge.filter(near)
  if (seeds.length < edge.length * 0.6) return false

  const gone = new Uint8Array(w * h)
  const stack = new Int32Array(w * h)
  let top = 0
  for (const i of seeds) {
    if (gone[i]) continue
    gone[i] = 1
    stack[top++] = i
  }
  let removed = top

  const reach = (from: number, to: number): void => {
    if (gone[to] || !near(to)) return
    const a = from * 4
    const b = to * 4
    const r = px[a] - px[b]
    const g = px[a + 1] - px[b + 1]
    const bl = px[a + 2] - px[b + 2]
    if (r * r + g * g + bl * bl > LOCAL) return
    gone[to] = 1
    stack[top++] = to
    removed += 1
  }

  while (top > 0) {
    const i = stack[--top]
    const x = i % w
    if (x > 0) reach(i, i - 1)
    if (x < w - 1) reach(i, i + 1)
    if (i >= w) reach(i, i - w)
    if (i < w * (h - 1)) reach(i, i + w)
  }

  const share = removed / (w * h)
  if (share < 0.08 || share > 0.94) return false

  for (let i = 0; i < gone.length; i += 1) {
    if (gone[i]) {
      px[i * 4 + 3] = 0
      continue
    }
    const x = i % w
    if (
      (x > 0 && gone[i - 1]) ||
      (x < w - 1 && gone[i + 1]) ||
      (i >= w && gone[i - w]) ||
      (i < w * (h - 1) && gone[i + w])
    ) {
      px[i * 4 + 3] >>= 1
    }
  }
  return true
}

/**
 * Browser-side background removal helper: decodes a File onto an offscreen canvas,
 * runs `cutBackground`, and returns a transparent PNG Blob if removal succeeded.
 */
export async function removeImageBackground(
  file: File,
  maxSide: number = CUTOUT_MAX_SIDE
): Promise<{ blob: Blob; width: number; height: number } | null> {
  const bitmap = await createImageBitmap(file)
  try {
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
    const w = Math.max(1, Math.round(bitmap.width * scale))
    const h = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement("canvas")
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext("2d")
    if (!ctx) return null
    ctx.drawImage(bitmap, 0, 0, w, h)
    const imgData = ctx.getImageData(0, 0, w, h)
    if (!cutBackground(imgData.data, w, h)) {
      return null
    }
    ctx.putImageData(imgData, 0, 0)
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/png")
    )
    if (!blob) return null
    return { blob, width: w, height: h }
  } finally {
    bitmap.close()
  }
}
