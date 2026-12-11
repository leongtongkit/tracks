// Ported from the LV-Chordia JavaScript runtime (MIT, Music X Lab; see
// src/vendor/lv-chordia/README.md), which extracted it from audiorective (MIT).
// Kept numerically faithful: the radix-2 plan cache and float64 butterfly math
// are exactly the original's.
class SpectrumArgumentError extends RangeError {
  argument: string
  constructor(argument: string, message: string) {
    super(message)
    this.name = 'SpectrumArgumentError'
    this.argument = argument
  }
}
const isPowerOfTwo = (n: number): boolean => Number.isInteger(n) && n >= 2 && (n & n - 1) === 0
function assertSize(name: string, size: number): void {
  if (!isPowerOfTwo(size) || size > 65536) throw new SpectrumArgumentError(name, `${name} must be a power of two from 2 to 65536, got ${size}.`)
}
export function windowFunction(kind: 'hann' | 'hamming' | 'blackman' | 'rectangular', length: number, periodic = true): Float64Array {
  if (!Number.isInteger(length) || length < 1)
    throw new SpectrumArgumentError('length', `length must be a whole number of at least 1, got ${length}.`)
  const out = new Float64Array(length)
  const period = periodic ? length : Math.max(length - 1, 1)
  for (let i = 0; i < length; i++) {
    const x = 2 * Math.PI * i / period
    switch (kind) {
      case 'hann': out[i] = 0.5 - 0.5 * Math.cos(x); break
      case 'hamming': out[i] = 0.54 - 0.46 * Math.cos(x); break
      case 'blackman': out[i] = 0.42 - 0.5 * Math.cos(x) + 0.08 * Math.cos(2 * x); break
      case 'rectangular': out[i] = 1; break
    }
  }
  return out
}
interface FftPlan { size: number, reverse: Uint32Array, cos: Float64Array, sin: Float64Array }
const plans = new Map<number, FftPlan>()
function planFor(size: number): FftPlan {
  let plan = plans.get(size)
  if (plan) return plan
  const reverse = new Uint32Array(size)
  const cos = new Float64Array(size / 2)
  const sin = new Float64Array(size / 2)
  const bits = Math.log2(size)
  for (let i = 0; i < size; i++) {
    let r = 0
    for (let b = 0; b < bits; b++) if (i & 1 << b) r |= 1 << bits - 1 - b
    reverse[i] = r
  }
  for (let i = 0; i < size / 2; i++) {
    cos[i] = Math.cos(2 * Math.PI * i / size)
    sin[i] = -Math.sin(2 * Math.PI * i / size)
  }
  plan = { size, reverse, cos, sin }
  plans.set(size, plan)
  return plan
}
function transform(plan: FftPlan, re: Float64Array, im: Float64Array): void {
  const n = plan.size
  for (let i = 0; i < n; i++) {
    const j = plan.reverse[i]!
    if (j > i) {
      let tmp = re[i]!
      re[i] = re[j]!
      re[j] = tmp
      tmp = im[i]!
      im[i] = im[j]!
      im[j] = tmp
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
export function fft(frame: Float64Array): { real: Float32Array, imag: Float32Array, magnitude: Float32Array } {
  const size = frame.length
  assertSize('frame.length', size)
  const re = new Float64Array(size)
  const im = new Float64Array(size)
  for (let i = 0; i < size; i++) re[i] = frame[i]!
  transform(planFor(size), re, im)
  const bins = size / 2 + 1
  const real = new Float32Array(bins)
  const imag = new Float32Array(bins)
  const magnitude = new Float32Array(bins)
  for (let k = 0; k < bins; k++) {
    real[k] = re[k]!
    imag[k] = im[k]!
    magnitude[k] = Math.hypot(re[k]!, im[k]!)
  }
  return { real, imag, magnitude }
}
