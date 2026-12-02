// The note finder's own thread. On first use it loads Spotify's Basic Pitch model and the ONNX
// runtime that plays it (both only now, never with the studio); then it turns audio into notes.
// The audio stays in this browser: nothing is sent anywhere.

import * as ort from 'onnxruntime-web/wasm'
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url'
import modelUrl from '../../vendor/basic-pitch/nmp.onnx?url'
import { AUDIO_N_SAMPLES, decodeNotes, N_FREQ_BINS, SAMPLE_RATE, unwrap, windowAudio } from './basic-pitch'
import { resample, toMono } from './resample'
import type { PitchRequest, PitchResponse } from './to-notes'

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

const reply = (msg: PitchResponse): void => self.postMessage(msg)

self.onmessage = async (e: MessageEvent<PitchRequest>) => {
  const { id, channels, rate } = e.data
  let model: ort.InferenceSession
  try {
    model = await load()
  } catch (err) {
    reply({ id, type: 'error', stage: 'load', message: String(err) })
    return
  }
  try {
    reply({ id, type: 'progress', frac: 0 })
    const audio = resample(toMono(channels), rate, SAMPLE_RATE)
    const windows = windowAudio(audio)
    const notes: Float32Array[] = []
    const onsets: Float32Array[] = []
    for (let w = 0; w < windows.length; w++) {
      const out = await model.run({ 'serving_default_input_2:0': new ort.Tensor('float32', windows[w], [1, AUDIO_N_SAMPLES, 1]) })
      notes.push(out['StatefulPartitionedCall:1'].data as Float32Array)
      onsets.push(out['StatefulPartitionedCall:2'].data as Float32Array)
      reply({ id, type: 'progress', frac: (w + 1) / windows.length })
    }
    const n = unwrap(notes, N_FREQ_BINS, audio.length)
    const o = unwrap(onsets, N_FREQ_BINS, audio.length)
    reply({ id, type: 'done', notes: decodeNotes(n.grid, o.grid, n.frames) })
  } catch (err) {
    reply({ id, type: 'error', stage: 'run', message: String(err) })
  }
}
