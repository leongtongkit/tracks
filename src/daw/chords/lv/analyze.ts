// The LV-Chordia analyzer, ported from the upstream runtime's index.js (MIT,
// Music X Lab; see src/vendor/lv-chordia/README.md) with two local changes,
// both marked: assets come from this site's own vendored files (SHA-verified
// against the publishers' pinned hashes) and the resample boundary is our own
// soxr port instead of the LGPL Soxr WASM (parity proven on the C-G-Am-F
// probe: identical chords, same boundaries to 10 ms).
import type * as ortTypes from 'onnxruntime-web'
import { resample, SOXR_HQ } from '../../pitch/resample'
import { estimateTuning } from './tuning'
import { hybridCqt, type HydratedPlan } from './cqt'
import { decodeRaw, type ChordTemplateEntry, type RawChord } from './decoder'
import { checkAbort, planLoader, type Asset } from './assets'

export const SAMPLE_RATE = 22050
const FRAME_SECONDS = 512 / SAMPLE_RATE
const HEADS = [
  ['triad', 73], ['bass', 13], ['seventh', 4], ['ninth', 4], ['eleventh', 3], ['thirteenth', 3],
] as const

// the publishers' pinned hashes, from the upstream runtime's artifacts.js
export const PINNED = {
  model: '3ab5f4ca5c2a9434e7acba195ba268b9d6e3c6bd6fe801f3fb5351b42358bfc0',
  dspIndex: 'a3b8a5b7043c757e8718192ee974d63dd3c458b36b1b7263dbf9f416bb8cad9c',
  chords: '8f5d25b694fc4e581e6a0d6cd9f07648dae2a2e1926a9d3287baaa4a76b62b0b',
} as const

export interface ChordSegment { start: number, end: number, chord: string }
export interface AnalyzeResult {
  chords: ChordSegment[]
  tuning: number
  durationSeconds: number
  analyzedDurationSeconds: number
}
export type Progress = (stage: 'model' | 'tuning' | 'cqt' | 'inference' | 'decoding' | 'complete', fraction: number) => void

// LOCAL CHANGE: the upstream boundary downloads a LGPL Soxr WASM and drives its
// C API; we use the app's soxr port for the exact 2:1 halving the CQT needs,
// scaled the way the native boundary scales it.
const downsample = (input: Float32Array): Float32Array => {
  const half = resample(input, 2, 1, SOXR_HQ)
  const gain = 1 / Math.sqrt(0.5)
  const out = new Float32Array(half.length)
  for (let i = 0; i < half.length; i++) out[i] = half[i]! * gain
  return out
}

const nextTask = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0))

export function createAnalyzer(ort: typeof ortTypes, artifacts: { model: Asset, dspIndex: Asset, chords: Asset, plans: Map<string, Asset> }): {
  /** Loads the model and its tables now, so a download failure is a load
   *  failure (with the "check your connection" message), not a run failure. */
  preload: (signal?: AbortSignal, progress?: Progress) => Promise<void>
  analyze: (pcm: Float32Array, opts?: { signal?: AbortSignal, onProgress?: Progress }) => Promise<AnalyzeResult>
  dispose: () => Promise<void>
} {
  interface Ready { session: ortTypes.InferenceSession, loadPlan: (binIndex: number) => Promise<HydratedPlan>, template: ChordTemplateEntry[] }
  let ready: Promise<Ready> | null = null
  // one analysis at a time, but a request that arrives while another unwinds
  // WAITS its turn instead of failing: a cancelled predecessor releases at its
  // next abort checkpoint, then the queued run proceeds
  let tail: Promise<void> = Promise.resolve()
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const previous = tail
    let release: () => void
    tail = new Promise<void>(resolve => (release = resolve))
    return previous.then(fn, fn).finally(() => release!())
  }
  const load = (signal: AbortSignal | undefined, progress?: Progress): Promise<Ready> => {
    progress?.('model', 0)
    const opened = (async () => {
      const [model, indexBytes, chordBytes] = await Promise.all([
        fetch(artifacts.model.url, { signal }).then(async r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return new Uint8Array(await r.arrayBuffer()) as Uint8Array<ArrayBuffer> }),
        fetch(artifacts.dspIndex.url, { signal }).then(async r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return new Uint8Array(await r.arrayBuffer()) as Uint8Array<ArrayBuffer> }),
        fetch(artifacts.chords.url, { signal }).then(async r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return new Uint8Array(await r.arrayBuffer()) as Uint8Array<ArrayBuffer> }),
      ])
      checkAbort(signal)
      // the SHA-256 checks: a swapped or truncated file refuses to run
      const sha = async (bytes: Uint8Array<ArrayBuffer>): Promise<string> =>
        [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(x => x.toString(16).padStart(2, '0')).join('')
      if (await sha(model) !== PINNED.model) throw new Error('LV model SHA256 mismatch')
      if (await sha(indexBytes) !== PINNED.dspIndex) throw new Error('LV DSP index SHA256 mismatch')
      if (await sha(chordBytes) !== PINNED.chords) throw new Error('LV chord dictionary SHA256 mismatch')
      const index = JSON.parse(new TextDecoder().decode(indexBytes))
      const template = JSON.parse(new TextDecoder().decode(chordBytes)) as ChordTemplateEntry[]
      if (!Array.isArray(template) || template.length !== 301 || template.some(x => !Array.isArray(x.array) || x.array.length !== 6 || typeof x.name !== 'string'))
        throw new Error('Expected the native submission chord dictionary')
      const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] })
      try {
        if (JSON.stringify(session.inputNames) !== '["cqt"]' || JSON.stringify(session.outputNames) !== JSON.stringify(HEADS.map(x => x[0])))
          throw new Error('LV tensor contract must expose cqt and the six native probability heads')
        checkAbort(signal)
        progress?.('model', 1)
        return { session, loadPlan: planLoader(index, artifacts.plans, signal), template }
      } catch (error) {
        await session.release()
        throw error
      }
    })()
    opened.catch(() => { if (ready === opened) ready = null }) // a failed load is tried again next time
    return opened
  }
  return {
    async preload(signal?: AbortSignal, progress?: Progress): Promise<void> {
      await (ready ??= load(signal, progress))
    },
    analyze(pcm, { signal, onProgress: progress } = {}) {
      if (!(pcm instanceof Float32Array) || pcm.length < 2) throw new TypeError('Expected nonempty mono float32 PCM at 22050 Hz')
      for (const value of pcm) if (!Number.isFinite(value)) throw new TypeError('PCM must be finite')
      return exclusive(async () => {
        checkAbort(signal) // cancelled while waiting your turn: stop here
        let input: ortTypes.Tensor | undefined
        const outputs: ortTypes.Tensor[] = []
        try {
        const opened = (ready ??= load(signal, progress))
        const loaded = await opened
        const { session, loadPlan, template } = loaded
        checkAbort(signal)
        progress?.('tuning', 0)
        const tuning = estimateTuning(pcm)
        const plan = await loadPlan(tuning.binIndex)
        await nextTask()
        checkAbort(signal)
        progress?.('cqt', 0)
        const features = hybridCqt(pcm, plan, downsample)
        await nextTask()
        checkAbort(signal)
        progress?.('inference', 0)
        input = new ort.Tensor('float32', features.data, features.shape)
        const raw = await session.run({ cqt: input })
        checkAbort(signal)
        const rows = features.shape[0]!
        const heads = HEADS.map(([name, width]) => {
          const tensor = raw[name]
          if (tensor?.type !== 'float32' || !(tensor.data instanceof Float32Array) ||
              JSON.stringify(tensor.dims) !== JSON.stringify([rows, width]) || tensor.data.length !== rows * width)
            throw new Error(`Invalid LV ${name} output`)
          for (const value of tensor.data) if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error('Invalid LV probability')
          outputs.push(tensor)
          return tensor.data as Float32Array
        })
        await nextTask()
        checkAbort(signal)
        progress?.('decoding', 0)
        const rawChords: RawChord[] = decodeRaw(heads, HEADS.map(([, width]) => [rows, width] as [number, number]), template)
        checkAbort(signal)
        progress?.('complete', 1)
        return {
          chords: rawChords.map(([s, e, chord]) => ({ start: s, end: e, chord })),
          tuning: tuning.tuning,
          durationSeconds: pcm.length / SAMPLE_RATE,
          analyzedDurationSeconds: rows * FRAME_SECONDS,
        }
        } finally {
          input?.dispose()
          for (const tensor of new Set(outputs)) tensor.dispose()
        }
      })
    },
    dispose: () => exclusive(async () => {
      const previous = ready
      ready = null
      const held = await previous
      await held?.session.release()
    }),
  }
}
