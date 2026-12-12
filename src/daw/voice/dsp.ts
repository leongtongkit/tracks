// The DPDFNet streaming pipeline's signal math, ported from the reference
// inference (onnx_model/infer_dpdfnet_onnx.py, Apache-2.0) exactly as the
// offline probe validated it: a Vorbis window of 960 samples, hop 480,
// centred reflect-padded STFT, per-frame enhancement, then the matching
// overlap-add ISTFT. The frame transform is a 960-point DFT — not a power of
// two — so it runs through Bluestein's chirp-z algorithm on a 2048-point
// radix-2 FFT. Pure and dependency-free so the tests can check the round trip.

export const WIN = 960
export const HOP = 480
export const BINS = WIN / 2 + 1 // 481

/** The Vorbis window the model's metadata names (`window_type = vorbis`). */
export function vorbisWindow(n: number = WIN): Float64Array {
  const half = n / 2
  const w = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const s = Math.sin((Math.PI / 2) * (i + 0.5) / half)
    w[i] = Math.sin((Math.PI / 2) * s * s)
  }
  return w
}

// ---- radix-2 complex FFT (power-of-two sizes, in place) ----

interface R2Plan { reverse: Uint32Array, cos: Float64Array, sin: Float64Array }
const r2Plans = new Map<number, R2Plan>()
function r2PlanFor(size: number): R2Plan {
  let plan = r2Plans.get(size)
  if (plan) return plan
  const bits = Math.round(Math.log2(size))
  const reverse = new Uint32Array(size)
  for (let i = 0; i < size; i++) {
    let r = 0
    for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b)
    reverse[i] = r
  }
  const cos = new Float64Array(size / 2)
  const sin = new Float64Array(size / 2)
  for (let i = 0; i < size / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / size)
    sin[i] = -Math.sin((2 * Math.PI * i) / size)
  }
  plan = { reverse, cos, sin }
  r2Plans.set(size, plan)
  return plan
}

function fftR2(re: Float64Array, im: Float64Array): void {
  const n = re.length
  const plan = r2PlanFor(n)
  for (let i = 0; i < n; i++) {
    const j = plan.reverse[i]!
    if (j > i) {
      let t = re[i]!
      re[i] = re[j]!
      re[j] = t
      t = im[i]!
      im[i] = im[j]!
      im[j] = t
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1
    const step = n / size
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k++) {
        const a = start + k
        const b = a + half
        const c = plan.cos[k * step]!
        const d = plan.sin[k * step]!
        const tr = re[b]! * c - im[b]! * d
        const ti = re[b]! * d + im[b]! * c
        re[b] = re[a]! - tr
        im[b] = im[a]! - ti
        re[a] = re[a]! + tr
        im[a] = im[a]! + ti
      }
    }
  }
}

/** Inverse of `fftR2`, in place: conj-forward-conj over the same plan. */
function ifftR2(re: Float64Array, im: Float64Array): void {
  for (let i = 0; i < im.length; i++) im[i] = -im[i]!
  fftR2(re, im)
  const s = 1 / re.length
  for (let i = 0; i < im.length; i++) {
    re[i]! *= s
    im[i] = -im[i]! * s
  }
}

// ---- Bluestein exact N-point DFT (N = 960) via the 2048-point FFT ----

const BLU_M = 2048 // >= 2*WIN - 1

interface BluPlan {
  chirpRe: Float64Array // exp(-i*pi*k^2/N) for k in 0..N-1 (k^2 mod 2N)
  chirpIm: Float64Array
  bRe: Float64Array // chirp conjugate, zero-padded to M
  bIm: Float64Array
}
let bluPlan: BluPlan | null = null
function bluPlanFor(n: number): BluPlan {
  if (bluPlan) return bluPlan
  const chirpRe = new Float64Array(n)
  const chirpIm = new Float64Array(n)
  for (let k = 0; k < n; k++) {
    // k^2 mod 2N keeps the angle exact as the quadratic grows
    const m = (k * k) % (2 * n)
    chirpRe[k] = Math.cos((-Math.PI * m) / n)
    chirpIm[k] = Math.sin((-Math.PI * m) / n)
  }
  const bRe = new Float64Array(BLU_M)
  const bIm = new Float64Array(BLU_M)
  for (let k = 0; k < n; k++) {
    bRe[k] = chirpRe[k]!
    bIm[k] = -chirpIm[k]!
    if (k > 0) {
      bRe[BLU_M - k] = bRe[k]!
      bIm[BLU_M - k] = bIm[k]!
    }
  }
  fftR2(bRe, bIm)
  bluPlan = { chirpRe, chirpIm, bRe, bIm }
  return bluPlan
}

/** Forward 960-point DFT of a real frame -> half spectrum (481 bins). */
export function dftReal(frame: Float64Array, outRe: Float64Array, outIm: Float64Array): void {
  const n = WIN
  const p = bluPlanFor(n)
  const aRe = new Float64Array(BLU_M)
  const aIm = new Float64Array(BLU_M)
  for (let k = 0; k < n; k++) {
    const c = p.chirpRe[k]!
    const s = p.chirpIm[k]!
    const x = frame[k]!
    aRe[k] = x * c
    aIm[k] = x * s
  }
  fftR2(aRe, aIm)
  for (let i = 0; i < BLU_M; i++) {
    const r = aRe[i]!, im = aIm[i]!
    aRe[i] = r * p.bRe[i]! - im * p.bIm[i]!
    aIm[i] = r * p.bIm[i]! + im * p.bRe[i]!
  }
  ifftR2(aRe, aIm)
  for (let k = 0; k < BINS; k++) {
    const c = p.chirpRe[k]!
    const s = p.chirpIm[k]!
    const vr = aRe[k]!
    const vi = aIm[k]!
    outRe[k] = vr * c - vi * s
    outIm[k] = vr * s + vi * c
  }
}

/** Inverse: 481 half-spectrum bins -> 960 real samples (imag ~ 0).
 *  x[t] = conj(forwardBluestein(conj(X))[t]) / N, so the input is the
 *  conjugated spectrum times the chirp, and the output is the conjugated
 *  convolution's real part, scaled. */
export function idftReal(re: Float64Array, im: Float64Array, out: Float64Array): void {
  const n = WIN
  const p = bluPlanFor(n)
  const aRe = new Float64Array(BLU_M)
  const aIm = new Float64Array(BLU_M)
  for (let k = 0; k < n; k++) {
    const b = k < BINS ? k : n - k
    const c = p.chirpRe[k]!
    const s = p.chirpIm[k]!
    const xr = re[b]!
    const xi = k < BINS ? im[b]! : -im[b]!
    // conj(X) * chirp
    aRe[k] = xr * c + xi * s
    aIm[k] = xr * s - xi * c
  }
  fftR2(aRe, aIm)
  for (let i = 0; i < BLU_M; i++) {
    const r = aRe[i]!, im2 = aIm[i]!
    aRe[i] = r * p.bRe[i]! - im2 * p.bIm[i]!
    aIm[i] = r * p.bIm[i]! + im2 * p.bRe[i]!
  }
  ifftR2(aRe, aIm)
  for (let k = 0; k < n; k++) {
    const c = p.chirpRe[k]!
    const s = p.chirpIm[k]!
    out[k] = (aRe[k]! * c - aIm[k]! * s) / n
  }
}

// ---- centred STFT / ISTFT with reflect padding (librosa semantics) ----

/** Frames of the centred reflect-padded STFT: frame t covers padded index
 *  t*HOP .. t*HOP+WIN. `x` must already carry the model's required tail pad. */
export function frameCount(length: number): number {
  return 1 + Math.floor(length / HOP)
}

function reflectPad(x: Float32Array, width: number): Float64Array {
  const out = new Float64Array(x.length + 2 * width)
  for (let i = 0; i < width; i++) out[i] = x[width - i] ?? x[0]!
  for (let i = 0; i < x.length; i++) out[width + i] = x[i]!
  const last = x.length - 1
  for (let i = 0; i < width; i++) out[width + x.length + i] = x[last - 1 - i] ?? x[last]!
  return out
}

/** One windowed forward transform of frame `t` into `re`/`im` (BINS each). */
export function analyseFrame(padded: Float64Array, t: number, window: Float64Array, re: Float64Array, im: Float64Array): void {
  const buf = new Float64Array(WIN)
  const off = t * HOP
  for (let i = 0; i < WIN; i++) buf[i] = padded[off + i]! * window[i]!
  dftReal(buf, re, im)
}

/** Overlap-add resynthesis of enhanced frames, the inverse of the above.
 *  Returns the signal with the centre padding stripped, matching the input
 *  length that produced `frames`. */
export function synthesise(frames: { re: Float64Array, im: Float64Array }[], window: Float64Array, outLength: number): Float64Array {
  const y = new Float64Array((frames.length - 1) * HOP + WIN)
  const env = new Float64Array(y.length)
  const buf = new Float64Array(WIN)
  for (let t = 0; t < frames.length; t++) {
    idftReal(frames[t]!.re, frames[t]!.im, buf)
    const off = t * HOP
    for (let i = 0; i < WIN; i++) {
      y[off + i]! += buf[i]! * window[i]!
      env[off + i]! += window[i]! * window[i]!
    }
  }
  const out = new Float64Array(outLength)
  for (let i = 0; i < outLength; i++) {
    const j = i + WIN / 2 // strip the centre pad
    out[i] = env[j]! > 1e-11 ? y[j]! / env[j]! : 0
  }
  return out
}

/** The STFT's front end: pad the tail with WIN zeros (the model needs the
 *  future to flush), then reflect-pad for the centring. */
export function padForStft(x: Float32Array): Float64Array {
  const tailed = new Float32Array(x.length + WIN)
  tailed.set(x)
  return reflectPad(tailed, WIN / 2)
}
