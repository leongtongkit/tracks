// Page prep for a photographed page: even out the lighting, then turn the page level. A clean scan (flat white
// paper, staff lines already level) comes back untouched, the same array, without any resampling.

export interface Prepared { gray: Uint8Array; w: number; h: number; angle: number }

const FLAT_PAPER = 250 // paper at least this bright (all but a few blocks) counts as evenly lit
const PAPER = 238 // after levelling, anything this bright is paper: noise and blur haze go to pure white
const MAX_SKEW = 5, MIN_SKEW = 0.1

// Paper brightness per pixel: a max filter over blocks wider than any mark (ink vanishes, paper stays), spread a
// little so a big mark cannot leave a hole, then read back with bilinear sampling. null when the page is already flat.
function paperLevel(gray: Uint8Array, w: number, h: number): { bs: number; gw: number; gh: number; bg: Float32Array } | null {
  const bs = Math.max(8, Math.round(Math.max(w, h) / 160))
  const gw = Math.ceil(w / bs), gh = Math.ceil(h / bs)
  const m = new Uint8Array(gw * gh)
  for (let y = 0; y < h; y++) {
    const row = y * w, by = ((y / bs) | 0) * gw
    for (let x = 0; x < w; x++) { const b = by + ((x / bs) | 0); if (gray[row + x] > m[b]) m[b] = gray[row + x] }
  }
  let dim = 0
  for (let i = 0; i < m.length; i++) if (m[i] < FLAT_PAPER) dim++
  if (dim <= m.length * 0.02) return null // a few blocks full of ink do not make the light uneven
  const d = new Uint8Array(m.length)
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    let v = 0
    for (let j = Math.max(0, y - 1); j <= Math.min(gh - 1, y + 1); j++) for (let i = Math.max(0, x - 1); i <= Math.min(gw - 1, x + 1); i++) v = Math.max(v, m[j * gw + i])
    d[y * gw + x] = v
  }
  const bg = new Float32Array(m.length)
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    let s = 0, n = 0
    for (let j = Math.max(0, y - 1); j <= Math.min(gh - 1, y + 1); j++) for (let i = Math.max(0, x - 1); i <= Math.min(gw - 1, x + 1); i++) { s += d[j * gw + i]; n++ }
    bg[y * gw + x] = s / n
  }
  return { bs, gw, gh, bg }
}

export function flattenLighting(gray: Uint8Array, w: number, h: number): Uint8Array {
  const p = paperLevel(gray, w, h)
  if (!p) return gray
  const { bs, gw, gh, bg } = p
  const out = new Uint8Array(gray.length)
  const cx = new Int32Array(w), fx = new Float32Array(w)
  for (let x = 0; x < w; x++) { const g = Math.min(gw - 1, Math.max(0, (x + 0.5) / bs - 0.5)); cx[x] = Math.min(gw - 2, g | 0); fx[x] = g - cx[x] }
  const single = gw < 2 || gh < 2
  for (let y = 0; y < h; y++) {
    const g = Math.min(gh - 1, Math.max(0, (y + 0.5) / bs - 0.5)), y0 = single ? 0 : Math.min(gh - 2, g | 0), fy = single ? 0 : g - y0
    const r0 = y0 * gw, r1 = Math.min(gh - 1, y0 + 1) * gw
    for (let x = 0; x < w; x++) {
      const x0 = single ? 0 : cx[x], x1 = Math.min(gw - 1, x0 + 1), f = single ? 0 : fx[x]
      const top = bg[r0 + x0] * (1 - f) + bg[r0 + x1] * f, bot = bg[r1 + x0] * (1 - f) + bg[r1 + x1] * f
      const level = Math.max(60, top * (1 - fy) + bot * fy)
      const v = (gray[y * w + x] * 255) / level
      out[y * w + x] = v >= PAPER ? 255 : (v + 0.5) | 0
    }
  }
  return out
}

// Sharpness of the horizontal ink projection if the page is turned by `deg` (clockwise, y down): ink on
// level staff lines piles into few rows, so the sum of squared row weights peaks.
function projectionScore(xs: Float32Array, ys: Float32Array, ws: Float32Array, n: number, h: number, w: number, deg: number): number {
  const t = Math.tan(deg * Math.PI / 180)
  const off = Math.abs(t) * w + 2
  const bins = new Float64Array(Math.ceil(h + 2 * off) + 3)
  for (let i = 0; i < n; i++) {
    const v = ys[i] - xs[i] * t + off, k = v | 0, f = v - k
    bins[k] += ws[i] * (1 - f); bins[k + 1] += ws[i] * f
  }
  let s = 0
  for (let i = 0; i < bins.length; i++) s += bins[i] * bins[i]
  return s
}

// The page's skew in degrees (clockwise positive), found within +-5 degrees on a shrunk copy of the page.
export function estimateSkew(gray: Uint8Array, w: number, h: number): number {
  const f = Math.max(1, Math.ceil(Math.max(w, h) / 1400))
  const sw = Math.floor(w / f), sh = Math.floor(h / f)
  if (sw < 16 || sh < 16) return 0
  const xs = new Float32Array(sw * sh), ys = new Float32Array(sw * sh), ws = new Float32Array(sw * sh)
  let n = 0
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    let s = 0
    for (let j = 0; j < f; j++) for (let i = 0; i < f; i++) s += gray[(y * f + j) * w + x * f + i]
    const dark = 255 - s / (f * f)
    if (dark > 80) { xs[n] = x; ys[n] = y; ws[n] = dark / 255; n++ }
  }
  if (n < 50) return 0
  let best = 0, bestS = -1
  for (let a = -MAX_SKEW; a <= MAX_SKEW + 1e-9; a += 0.25) {
    const s = projectionScore(xs, ys, ws, n, sh, sw, a)
    if (s > bestS) { bestS = s; best = a }
  }
  const mid = best
  for (let a = mid - 0.25; a <= mid + 0.25 + 1e-9; a += 0.05) {
    const s = projectionScore(xs, ys, ws, n, sh, sw, a)
    if (s > bestS) { bestS = s; best = a }
  }
  return Math.round(best * 20) / 20
}

// The page turned clockwise by `deg` about its centre, bilinear, white where there was no page.
export function rotateGray(gray: Uint8Array, w: number, h: number, deg: number): Uint8Array {
  const c = Math.cos(deg * Math.PI / 180), s = Math.sin(deg * Math.PI / 180)
  const out = new Uint8Array(gray.length).fill(255)
  const cx = (w - 1) / 2, cy = (h - 1) / 2
  for (let y = 0; y < h; y++) {
    const dy = y - cy
    for (let x = 0; x < w; x++) {
      const dx = x - cx
      const sx = cx + dx * c + dy * s, sy = cy - dx * s + dy * c
      if (sx < 0 || sy < 0 || sx > w - 1 || sy > h - 1) continue
      const x0 = sx | 0, y0 = sy | 0, x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1), fx = sx - x0, fy = sy - y0
      const a = gray[y0 * w + x0] * (1 - fx) + gray[y0 * w + x1] * fx
      const b = gray[y1 * w + x0] * (1 - fx) + gray[y1 * w + x1] * fx
      out[y * w + x] = (a * (1 - fy) + b * fy + 0.5) | 0
    }
  }
  return out
}

// `angle` is the skew that was found (0 when the page was left as it was).
export function preparePage(gray: Uint8Array, w: number, h: number): Prepared {
  const flat = flattenLighting(gray, w, h)
  const skew = estimateSkew(flat, w, h)
  if (Math.abs(skew) < MIN_SKEW) return { gray: flat, w, h, angle: 0 }
  return { gray: rotateGray(flat, w, h, -skew), w, h, angle: skew }
}
