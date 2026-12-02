// The bar finder's own thread. On first use it loads the Beat This! model and the ONNX runtime that
// plays it (both only now, never with the studio); then it finds the beats and downbeats of the
// audio it is sent. The audio stays in this browser: nothing is sent anywhere.

import * as ort from 'onnxruntime-web/wasm'
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url'
import modelUrl from '../../vendor/beat-this/beat_this_small0.onnx?url'
import { resample, SOXR_HQ } from '../pitch/resample'
import { aggregate, beatTimes, chunk, chunkStarts, logMelSpect, N_MELS, SAMPLE_RATE } from './beat-this'
import type { BeatRequest, BeatResponse } from './line-up-bars'

ort.env.wasm.numThreads = 1 // the page is not cross-origin isolated, so no shared-memory threads
ort.env.wasm.wasmPaths = { wasm: wasmUrl }

let session: Promise<ort.InferenceSession> | null = null
function load(): Promise<ort.InferenceSession> {
  session ??= (async () => {
    const res = await fetch(modelUrl)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return ort.InferenceSession.create(new Uint8Array(await res.arrayBuffer()), { executionProviders: ['wasm'] })
  })()
  session.catch(() => (session = null)) // a failed load is tried again next time
  return session
}

const reply = (msg: BeatResponse): void => self.postMessage(msg)

self.onmessage = async (e: MessageEvent<BeatRequest>) => {
  const { id, mono, rate } = e.data
  let model: ort.InferenceSession
  try {
    model = await load()
  } catch (err) {
    reply({ id, type: 'error', stage: 'load', message: String(err) })
    return
  }
  try {
    reply({ id, type: 'progress', frac: 0 })
    // upstream's signal2spect: the mono mix resampled by soxr (HQ) to 22,050 Hz
    const spect = logMelSpect(rate === SAMPLE_RATE ? mono : resample(mono, rate, SAMPLE_RATE, SOXR_HQ))
    const frames = spect.length / N_MELS
    const starts = chunkStarts(frames)
    const beat: Float32Array[] = []
    const downbeat: Float32Array[] = []
    for (let c = 0; c < starts.length; c++) {
      const { data, length } = chunk(spect, frames, starts[c])
      const out = await model.run({ spect: new ort.Tensor('float32', data, [1, length, N_MELS]) })
      beat.push(out.beat.data as Float32Array)
      downbeat.push(out.downbeat.data as Float32Array)
      reply({ id, type: 'progress', frac: (c + 1) / starts.length })
    }
    const { beats, downbeats } = beatTimes(aggregate(beat, starts, frames), aggregate(downbeat, starts, frames))
    reply({ id, type: 'done', beats, downbeats })
  } catch (err) {
    reply({ id, type: 'error', stage: 'run', message: String(err) })
  }
}
