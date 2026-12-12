// The music-symbol detector (copista-2m, vendored as two ONNX files): the page goes through the
// convolutional trunk, candidate cells are picked from its objectness map, a 3x3 grid of features is
// sampled under each candidate's box, and the verifier names, refines and describes each one. This is
// the TypeScript port of decode_reference() in src/vendor/copista/convert.py. Loaded only inside the
// scan worker, from this site's own SHA-verified copies of the models.
import type * as ortTypes from 'onnxruntime-web'
import classNames from '../../vendor/copista/classes.json'
import { imgszFor } from './staves'
import type { Det } from './read'

/** The vendored models' pinned SHA-256 and size (src/vendor/copista/README.md). */
export const PINNED = {
  trunk: '0944b64e8020e344abf551255364ef44fb90c73cf18897f690c5846956558c5b',
  verifier: '48f2a35b4be00b7fcf00918ce44f2e3a96a7b8b07724acf46d0c0883d1ad5301',
} as const
const SIZES = { trunk: 6707366, verifier: 992318 } as const

export const CONF = 0.05
const PEAK_MIN = CONF * 0.5
// Upstream keeps 4000 peaks; the verifier's attention grows with the square of that (about
// 850 MB at 4000), too much for a phone. Printed melody pages give 50 to 150, so 1500 only
// trims a very noisy photo, keeping its strongest peaks.
const K_PEAKS = 1500
const NMS_IOU = 0.7
const STRIDE = 4
const N_CLS = 270

export interface DetectorAsset { url: string, sha256: string }
export interface DetectorAssets { trunk: DetectorAsset, verifier: DetectorAsset }
export type DetectorProgress = (stage: 'model', fraction: number) => void

const nextTask = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0))
const abortError = (): DOMException => new DOMException('Operation aborted', 'AbortError')
const check = (signal?: AbortSignal): void => { if (signal?.aborted) throw abortError() }

// ---------------------------------------------------------------------------------------------------------
// Lanczos resize, as Pillow's Image.resize(LANCZOS) does it on an 8-bit image: two separable passes
// (horizontal, then vertical), 22-bit fixed-point coefficients, the result rounded back to 8 bits after each.

const PRECISION_BITS = 22

function lanczos(x: number): number {
  if (x <= -3 || x >= 3) return 0
  if (x === 0) return 1
  const a = Math.PI * x
  const b = a / 3
  return (Math.sin(a) / a) * (Math.sin(b) / b)
}

interface Coeffs { bounds: Int32Array, kk: Int32Array, ksize: number }

function coefficients(inSize: number, outSize: number): Coeffs {
  const scale = inSize / outSize
  const filterScale = Math.max(scale, 1)
  const support = 3 * filterScale
  const ksize = Math.ceil(support) * 2 + 1
  const bounds = new Int32Array(outSize * 2)
  const kk = new Int32Array(outSize * ksize)
  const k = new Float64Array(ksize)
  const ss = 1 / filterScale
  for (let xx = 0; xx < outSize; xx++) {
    const center = (xx + 0.5) * scale
    let xmin = Math.trunc(center - support + 0.5)
    if (xmin < 0) xmin = 0
    let xmax = Math.trunc(center + support + 0.5)
    if (xmax > inSize) xmax = inSize
    xmax -= xmin
    let ww = 0
    for (let x = 0; x < xmax; x++) {
      const w = lanczos((x + xmin - center + 0.5) * ss)
      k[x] = w
      ww += w
    }
    for (let x = 0; x < xmax; x++) {
      const w = ww !== 0 ? k[x]! / ww : k[x]!
      kk[xx * ksize + x] = Math.trunc(w < 0 ? -0.5 + w * (1 << PRECISION_BITS) : 0.5 + w * (1 << PRECISION_BITS))
    }
    bounds[xx * 2] = xmin
    bounds[xx * 2 + 1] = xmax
  }
  return { bounds, kk, ksize }
}

const clip8 = (v: number): number => {
  const r = Math.floor(v / (1 << PRECISION_BITS)) // an arithmetic shift of the (exact) integer sum
  return r < 0 ? 0 : r > 255 ? 255 : r
}

/** `gray` (w*h, 8-bit) resized to w2 x h2 the way Pillow's LANCZOS resize does. */
export function resizeLanczos(gray: Uint8Array, w: number, h: number, w2: number, h2: number): Uint8Array {
  const half = 1 << (PRECISION_BITS - 1)
  let src = gray
  if (w2 !== w) {
    const { bounds, kk, ksize } = coefficients(w, w2)
    const out = new Uint8Array(w2 * h)
    for (let y = 0; y < h; y++) {
      const row = y * w
      for (let x = 0; x < w2; x++) {
        const xmin = bounds[x * 2]!, n = bounds[x * 2 + 1]!, base = x * ksize
        let s = half
        for (let i = 0; i < n; i++) s += src[row + xmin + i]! * kk[base + i]!
        out[y * w2 + x] = clip8(s)
      }
    }
    src = out
  }
  if (h2 !== h) {
    const { bounds, kk, ksize } = coefficients(h, h2)
    const out = new Uint8Array(w2 * h2)
    for (let y = 0; y < h2; y++) {
      const ymin = bounds[y * 2]!, n = bounds[y * 2 + 1]!, base = y * ksize
      for (let x = 0; x < w2; x++) {
        let s = half
        for (let i = 0; i < n; i++) s += src[(ymin + i) * w2 + x]! * kk[base + i]!
        out[y * w2 + x] = clip8(s)
      }
    }
    src = out
  }
  return src === gray ? gray.slice() : src
}

/** Python's round(): halves go to the even neighbour. */
function roundHalfEven(v: number): number {
  const f = Math.floor(v)
  const d = v - f
  return d < 0.5 ? f : d > 0.5 ? f + 1 : f % 2 === 0 ? f : f + 1
}

// ---------------------------------------------------------------------------------------------------------
// Decode steps

interface Peaks { cy: Int32Array, cx: Int32Array, s: Float32Array }

/** Cells that are the maximum of their 3x3 neighbourhood (ties count) with sigmoid above PEAK_MIN, strongest K first. */
function pickPeaks(obj: Float32Array, H: number, W: number): Peaks {
  const p = new Float32Array(H * W)
  for (let i = 0; i < p.length; i++) p[i] = 1 / (1 + Math.exp(-obj[i]!))
  const found: number[] = []
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const v = p[y * W + x]!
      if (!(v > PEAK_MIN)) continue
      let top = true
      for (let dy = -1; dy <= 1 && top; dy++) {
        const yy = y + dy
        if (yy < 0 || yy >= H) continue
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx
          if (xx >= 0 && xx < W && p[yy * W + xx]! > v) { top = false; break }
        }
      }
      if (top) found.push(y * W + x)
    }
  }
  found.sort((a, b) => p[b]! - p[a]!) // stable: ties keep cell order
  const n = Math.min(found.length, K_PEAKS)
  const cy = new Int32Array(n), cx = new Int32Array(n), s = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const idx = found[i]!
    cy[i] = Math.floor(idx / W)
    cx[i] = idx % W
    s[i] = p[idx]!
  }
  return { cy, cx, s }
}

/** One axis of torchvision roi_align's sampling: the 6 sample positions of a box's 3 bins, as (low, high, weight of high, valid). */
function axisSamples(start: number, bin: number, size: number, lo: Int32Array, hi: Int32Array, wt: Float64Array, ok: Uint8Array): void {
  for (let i = 0; i < 6; i++) {
    const pos = Math.floor(i / 2) + ((i % 2) + 0.5) / 2
    let v = start + pos * bin
    ok[i] = v >= -1 && v <= size ? 1 : 0
    if (v < 0) v = 0
    let l = Math.floor(v)
    if (l >= size - 1) { l = size - 1; v = l }
    lo[i] = l
    hi[i] = Math.min(l + 1, size - 1)
    wt[i] = v - l
  }
}

// ---------------------------------------------------------------------------------------------------------

const ATTR_VOCAB: Record<string, string[]> = {
  staff_position: ['<na>', ...Array.from({ length: 49 }, (_, i) => String(i - 24))],
  stem_dir: ['<na>', 'down', 'up', 'both'],
  dots: ['<na>', '1', '2', '3', '4'],
  grace: ['<na>', 'acc', 'unacc'],
  voice_slot: ['<na>', '1', '2', '3', '4', '5', '6', '7', '8'],
}
const ATTR_PREFIXES = new Set(['note', 'rest', 'mRest', 'multiRest'])
const HAS_ATTRS = (classNames as string[]).map(c => ATTR_PREFIXES.has(c.split('_')[0]!))

async function verifiedBytes(asset: DetectorAsset, signal: AbortSignal | undefined, onBytes: (n: number) => void): Promise<ArrayBuffer> {
  check(signal)
  const response = await fetch(asset.url, { signal })
  if (!response.ok) throw new Error(`model download failed: HTTP ${response.status}`)
  let bytes: ArrayBuffer
  if (response.body) {
    const reader = response.body.getReader()
    const parts: Uint8Array[] = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      parts.push(value)
      total += value.length
      onBytes(value.length)
    }
    const all = new Uint8Array(total)
    let o = 0
    for (const p of parts) { all.set(p, o); o += p.length }
    bytes = all.buffer
  } else {
    bytes = await response.arrayBuffer()
    onBytes(bytes.byteLength)
  }
  check(signal)
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  const actual = [...new Uint8Array(hash)].map(x => x.toString(16).padStart(2, '0')).join('')
  if (actual !== asset.sha256) throw new Error('model SHA256 mismatch')
  return bytes
}

export interface DetectTimings { candidates: number, trunkMs: number, verifierMs: number, totalMs: number }

export function createDetector(ort: typeof ortTypes, assets: DetectorAssets): {
  /** Load both models now, so a download failure reads as a load failure. */
  preload: (signal?: AbortSignal, progress?: DetectorProgress) => Promise<void>
  /** Detect symbols on an 8-bit grayscale page; boxes are in the page's own pixels. */
  detect: (gray: Uint8Array, w: number, h: number, staffSpace: number, opts?: { signal?: AbortSignal, onProgress?: (fraction: number) => void }) => Promise<Det[]>
  /** What the last detect() did, for measurements. */
  last: () => DetectTimings | null
  dispose: () => Promise<void>
} {
  let trunk: ortTypes.InferenceSession | null = null
  let verifier: ortTypes.InferenceSession | null = null
  let loading: Promise<void> | null = null
  let lastRun: DetectTimings | null = null

  const ensure = (signal?: AbortSignal, progress?: DetectorProgress): Promise<void> => {
    loading ??= (async () => {
      progress?.('model', 0)
      let loaded = 0
      const sum = SIZES.trunk + SIZES.verifier
      const onBytes = (n: number): void => { loaded += n; progress?.('model', Math.min(0.95, loaded / sum) * 0.95) }
      const t = await verifiedBytes(assets.trunk, signal, onBytes)
      const v = await verifiedBytes(assets.verifier, signal, onBytes)
      trunk = await ort.InferenceSession.create(t, { executionProviders: ['wasm'] })
      verifier = await ort.InferenceSession.create(v, { executionProviders: ['wasm'] })
      progress?.('model', 1)
    })()
    loading.catch(() => (loading = null)) // a failed (or cancelled) load is tried again next time
    return loading
  }

  return {
    preload: ensure,
    last: () => lastRun,
    detect: async (gray, w, h, staffSpace, opts) => {
      const signal = opts?.signal
      const report = (f: number): void => opts?.onProgress?.(f)
      await ensure(signal)
      if (!trunk || !verifier) throw new Error('model not loaded')
      const t0 = performance.now()

      // the page at the model's scale: long side = imgsz, padded with white to multiples of 32
      const imgsz = imgszFor(staffSpace, Math.max(w, h))
      const s = imgsz / Math.max(w, h)
      const w2 = Math.max(32, roundHalfEven(w * s)), h2 = Math.max(32, roundHalfEven(h * s))
      const small = resizeLanczos(gray, w, h, w2, h2)
      const W = Math.ceil(w2 / 32) * 32, H = Math.ceil(h2 / 32) * 32
      let image: Float32Array | null = new Float32Array(H * W).fill(1)
      for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) image[y * W + x] = small[y * w2 + x]! / 255
      report(0.05)
      await nextTask()
      check(signal)

      const t1 = performance.now()
      const out = await trunk.run({ image: new ort.Tensor('float32', image, [1, 1, H, W]) })
      image = null
      const fT = out.f!, objT = out.obj!, regT = out.reg!
      const f = fT.data as Float32Array, obj = objT.data as Float32Array, reg = regT.data as Float32Array
      const fh = fT.dims[2]!, fw = fT.dims[3]!, C = fT.dims[1]!
      const trunkMs = performance.now() - t1
      report(0.5)
      await nextTask()
      check(signal)

      const { cy, cx, s: peak } = pickPeaks(obj, fh, fw)
      const n = peak.length
      if (n === 0) {
        lastRun = { candidates: 0, trunkMs, verifierMs: 0, totalMs: performance.now() - t0 }
        return []
      }
      const plane = fh * fw
      const r = new Float64Array(n * 4) // log w, log h, dx, dy (cells)
      for (let i = 0; i < n; i++) {
        const cell = cy[i]! * fw + cx[i]!
        for (let j = 0; j < 4; j++) r[i * 4 + j] = reg[j * plane + cell]!
      }

      // region features: 3x3 aligned roi_align (sampling ratio 2) on the dense box, then the centre feature
      const feats = new Float32Array(n * (C * 9 + C))
      const cells = new Float32Array(n * 2)
      const ylo = new Int32Array(6), yhi = new Int32Array(6), ywt = new Float64Array(6), yok = new Uint8Array(6)
      const xlo = new Int32Array(6), xhi = new Int32Array(6), xwt = new Float64Array(6), xok = new Uint8Array(6)
      const tapIdx = new Int32Array(9 * 16), tapW = new Float64Array(9 * 16), tapN = new Int32Array(9)
      for (let i = 0; i < n; i++) {
        const bw = Math.exp(Math.min(r[i * 4]!, 6)) * STRIDE, bh = Math.exp(Math.min(r[i * 4 + 1]!, 6)) * STRIDE
        const px = (cx[i]! + r[i * 4 + 2]!) * STRIDE, py = (cy[i]! + r[i * 4 + 3]!) * STRIDE
        const x1 = (px - bw / 2) / STRIDE - 0.5, y1 = (py - bh / 2) / STRIDE - 0.5
        const x2 = (px + bw / 2) / STRIDE - 0.5, y2 = (py + bh / 2) / STRIDE - 0.5
        axisSamples(y1, (y2 - y1) / 3, fh, ylo, yhi, ywt, yok)
        axisSamples(x1, (x2 - x1) / 3, fw, xlo, xhi, xwt, xok)
        for (let by = 0; by < 3; by++) {
          for (let bx = 0; bx < 3; bx++) {
            let t = 0
            const bin = by * 3 + bx
            for (let sy = 0; sy < 2; sy++) {
              const iy = by * 2 + sy
              if (!yok[iy]) continue
              for (let sx = 0; sx < 2; sx++) {
                const ix = bx * 2 + sx
                if (!xok[ix]) continue
                const wy = ywt[iy]!, wx = xwt[ix]!
                const base = bin * 16 + t
                tapIdx[base] = ylo[iy]! * fw + xlo[ix]!; tapW[base] = (1 - wy) * (1 - wx) / 4
                tapIdx[base + 1] = ylo[iy]! * fw + xhi[ix]!; tapW[base + 1] = (1 - wy) * wx / 4
                tapIdx[base + 2] = yhi[iy]! * fw + xlo[ix]!; tapW[base + 2] = wy * (1 - wx) / 4
                tapIdx[base + 3] = yhi[iy]! * fw + xhi[ix]!; tapW[base + 3] = wy * wx / 4
                t += 4
              }
            }
            tapN[bin] = t
          }
        }
        const o = i * (C * 9 + C)
        for (let c = 0; c < C; c++) {
          const pc = c * plane
          for (let bin = 0; bin < 9; bin++) {
            let acc = 0
            const base = bin * 16
            for (let t = 0; t < tapN[bin]!; t++) acc += f[pc + tapIdx[base + t]!]! * tapW[base + t]!
            feats[o + c * 9 + bin] = acc
          }
          feats[o + C * 9 + c] = f[pc + cy[i]! * fw + cx[i]!]!
        }
        cells[i * 2] = cy[i]!
        cells[i * 2 + 1] = cx[i]!
      }
      report(0.6)
      await nextTask()
      check(signal)

      const t2 = performance.now()
      const v = await verifier.run({ feats: new ort.Tensor('float32', feats, [1, n, C * 10]), cells: new ort.Tensor('float32', cells, [1, n, 2]) })
      const clsL = v.cls!.data as Float32Array, refine = v.refine!.data as Float32Array, attrL = v.attr!.data as Float32Array
      const na = v.attr!.dims[2]!
      const nl = v.cls!.dims[2]!
      const verifierMs = performance.now() - t2
      report(0.9)
      check(signal)

      // class, score and refined box per candidate
      const keep: number[] = []
      const cls = new Int32Array(n), score = new Float64Array(n), boxes = new Float64Array(n * 4)
      for (let i = 0; i < n; i++) {
        const o = i * nl
        let mx = -Infinity
        for (let j = 0; j < nl; j++) if (clsL[o + j]! > mx) mx = clsL[o + j]!
        let sum = 0, best = -1, bestE = -1
        for (let j = 0; j < nl; j++) {
          const e = Math.exp(clsL[o + j]! - mx)
          sum += e
          if (j < N_CLS && e > bestE) { bestE = e; best = j }
        }
        cls[i] = best
        score[i] = peak[i]! * (bestE / sum)
        if (!(score[i]! > CONF)) continue
        const lw = r[i * 4]! + refine[i * 4 + 2]!, lh = r[i * 4 + 1]! + refine[i * 4 + 3]!
        const bw = Math.exp(lw) * STRIDE, bh = Math.exp(lh) * STRIDE
        const x = (cx[i]! + r[i * 4 + 2]! + refine[i * 4]!) * STRIDE, y = (cy[i]! + r[i * 4 + 3]! + refine[i * 4 + 1]!) * STRIDE
        boxes[i * 4] = x - bw / 2; boxes[i * 4 + 1] = y - bh / 2; boxes[i * 4 + 2] = x + bw / 2; boxes[i * 4 + 3] = y + bh / 2
        keep.push(i)
      }

      // greedy per-class NMS, strongest first
      const byClass = new Map<number, number[]>()
      for (const i of keep) {
        const l = byClass.get(cls[i]!)
        if (l) l.push(i); else byClass.set(cls[i]!, [i])
      }
      const kept: number[] = []
      for (const ids0 of byClass.values()) {
        let ids = ids0.sort((a, b) => score[b]! - score[a]!)
        while (ids.length) {
          const i = ids[0]!
          kept.push(i)
          const ax = boxes[i * 4]!, ay = boxes[i * 4 + 1]!, bx = boxes[i * 4 + 2]!, by = boxes[i * 4 + 3]!
          const areaA = (bx - ax) * (by - ay)
          ids = ids.slice(1).filter(j => {
            const iw = Math.min(bx, boxes[j * 4 + 2]!) - Math.max(ax, boxes[j * 4]!)
            const ih = Math.min(by, boxes[j * 4 + 3]!) - Math.max(ay, boxes[j * 4 + 1]!)
            const inter = Math.max(iw, 0) * Math.max(ih, 0)
            const areaB = (boxes[j * 4 + 2]! - boxes[j * 4]!) * (boxes[j * 4 + 3]! - boxes[j * 4 + 1]!)
            return inter / (areaA + areaB - inter) <= NMS_IOU
          })
        }
      }
      kept.sort((a, b) => score[b]! - score[a]! || a - b)

      const round = (x: number, d: number): number => Math.round(x * 10 ** d) / 10 ** d
      const dets: Det[] = kept.map(i => {
        const rec: Det = {
          cls: (classNames as string[])[cls[i]!]!,
          conf: round(score[i]!, 3),
          xyxy: [round(boxes[i * 4]! / s, 1), round(boxes[i * 4 + 1]! / s, 1), round(boxes[i * 4 + 2]! / s, 1), round(boxes[i * 4 + 3]! / s, 1)],
        }
        if (HAS_ATTRS[cls[i]!]) {
          const attrs: Record<string, string> = {}, attrP: Record<string, number> = {}
          let off = 0
          for (const [name, vocab] of Object.entries(ATTR_VOCAB)) {
            let m = -Infinity, k = 0, sum = 0
            for (let j = 0; j < vocab.length; j++) if (attrL[i * na + off + j]! > m) { m = attrL[i * na + off + j]!; k = j }
            for (let j = 0; j < vocab.length; j++) sum += Math.exp(attrL[i * na + off + j]! - m)
            attrs[name] = vocab[k]!
            attrP[name] = round(1 / sum, 4)
            off += vocab.length
          }
          rec.attrs = attrs as Det['attrs']
          rec.attr_p = attrP
        }
        return rec
      })
      report(1)
      lastRun = { candidates: n, trunkMs, verifierMs, totalMs: performance.now() - t0 }
      return dets
    },
    dispose: async () => {
      await trunk?.release()
      await verifier?.release()
      trunk = verifier = null
      loading = null
    },
  }
}
