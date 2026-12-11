// Ported from the LV-Chordia JavaScript runtime (MIT, Music X Lab; see
// src/vendor/lv-chordia/README.md). Kept numerically faithful to the original:
// float32 rounding points, thresholds and iteration order all matter to parity.
/** Native librosa hybrid CQT orchestration for the LV-Chordia JavaScript entry.
 * Sparse kernels are algorithmic universal DSP tables, never fixture features.
 * Reads: unchanged spectral FFT, explicit plan metadata/binary and the
 * host-supplied 2:1 resample callback (our soxr port).
 */
import { fft, windowFunction } from './spectral'

const f32 = Math.fround

type DType = '<u2' | '<u4' | '<f4' | '<f8'
interface SliceRef { dtype: DType, offset: number, length: number }
interface BranchSpec {
  n_fft: number
  hop: number
  rows: number
  window: 'hann' | 'ones'
  phase: boolean
  stage: number
  startBin: number
  indices: number[] | Uint16Array
  indptr: number[] | Uint32Array
  real: number[] | Float32Array
  imag: number[] | Float32Array
  denominator: number[] | Float64Array
}
interface PlanMetadata {
  sampleRate: number
  hop: number
  bins: number
  binIndex: number
  tuning: number
  dataFile: string
  dataBytes: number
  dataSha256: string
  branches: BranchSpec[]
}

export type HydratedBranch = Omit<BranchSpec, 'indices' | 'indptr' | 'real' | 'imag' | 'denominator'> & {
  indices: Uint16Array
  indptr: Uint32Array
  real: Float32Array
  imag: Float32Array
  denominator: Float64Array
}
export type HydratedPlan = Omit<PlanMetadata, 'branches'> & { branches: HydratedBranch[] }

export function hydratePlan(metadata: PlanMetadata, bytes: ArrayBuffer): HydratedPlan {
  const types: Record<DType, Uint16ArrayConstructor | Uint32ArrayConstructor | Float32ArrayConstructor | Float64ArrayConstructor> = { '<u2': Uint16Array, '<u4': Uint32Array, '<f4': Float32Array, '<f8': Float64Array }
  const plan = { ...metadata, branches: metadata.branches.map(b => ({ ...b })) } as HydratedPlan
  for (const b of plan.branches) {
    for (const key of ['indices', 'indptr', 'real', 'imag', 'denominator'] as const) {
      const v = (b as unknown as Record<typeof key, SliceRef>)[key]
      const Type = types[v.dtype]
      if (!Type) throw new Error('Unknown plan dtype')
      ;(b as unknown as Record<typeof key, Uint16Array | Uint32Array | Float32Array | Float64Array>)[key] = new Type(bytes, v.offset, v.length) as Uint16Array
    }
  }
  return plan
}

function branchTransform(pcm: Float32Array, branch: HydratedBranch): { data: Float32Array, frames: number, rows: number } {
  const { n_fft: size, hop, rows } = branch
  const frames = 1 + Math.floor(pcm.length / hop)
  const result = new Float32Array(frames * rows)
  const input = new Float64Array(size)
  const window = branch.window === 'hann' ? windowFunction('hann', size) : null
  for (let t = 0; t < frames; t++) {
    const start = t * hop - size / 2
    for (let j = 0; j < size; j++) input[j] = (start + j >= 0 && start + j < pcm.length ? pcm[start + j] : 0) * (window ? window[j] : 1)
    const s = fft(input)
    let magnitudes: Float32Array | undefined
    if (!branch.phase) {
      magnitudes = new Float32Array(s.real.length)
      for (let k = 0; k < magnitudes.length; k++) magnitudes[k] = Math.hypot(s.real[k], s.imag[k])
    }
    for (let row = 0; row < rows; row++) {
      let re = 0, im = 0
      for (let n = branch.indptr[row]; n < branch.indptr[row + 1]; n++) {
        const k = branch.indices[n], a = branch.real[n], b = branch.imag[n]
        const c = branch.phase ? s.real[k] : magnitudes![k], d = branch.phase ? s.imag[k] : 0
        // scipy complex64 CSR accumulates complex64 products in row index order.
        re = f32(re + f32(f32(a * c) - f32(b * d)))
        im = f32(im + f32(f32(a * d) + f32(b * c)))
      }
      re = f32(re / branch.denominator[row]); im = f32(im / branch.denominator[row])
      result[t * rows + row] = Math.hypot(re, im)
    }
  }
  return { data: result, frames, rows }
}

export function hybridCqt(pcm: Float32Array, plan: HydratedPlan, resampleCallback: (input: Float32Array) => Float32Array): { data: Float32Array, shape: [number, number] } {
  if (!(pcm instanceof Float32Array) || pcm.length < 2) throw new RangeError('CQT needs float32 mono PCM with at least two samples')
  if (plan.sampleRate !== 22050 || plan.hop !== 512 || plan.bins !== 288) throw new Error('Unsupported plan')
  if (typeof resampleCallback !== 'function') throw new TypeError('A native-compatible Soxr resampler is required')
  const signals: Float32Array[] = [pcm]
  const lastStage = Math.max(...plan.branches.map(b => b.stage))
  for (let i = 1; i <= lastStage; i++) signals.push(resampleCallback(signals[i - 1]!))
  const transformed = plan.branches.map(b => branchTransform(signals[b.stage]!, b))
  const frames = Math.min(...transformed.map(x => x.frames))
  const data = new Float32Array(frames * 288)
  for (let i = 0; i < transformed.length; i++) {
    const branch = plan.branches[i]!, value = transformed[i]!
    for (let t = 0; t < frames; t++) data.set(value.data.subarray(t * value.rows, (t + 1) * value.rows), t * 288 + branch.startBin)
  }
  return { data, shape: [frames, 288] }
}
