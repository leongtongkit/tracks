// The chord finder's own thread. On first use it loads the LV-Chordia model,
// its DSP plans and the ONNX runtime that plays them (all only now, never
// with the studio); then it names the chords of the audio it is sent. The
// audio stays in this browser: nothing is sent anywhere.

import * as ort from 'onnxruntime-web/wasm'
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url'
import modelUrl from '../../vendor/lv-chordia/lv_chordia.onnx?url'
import chordsUrl from '../../vendor/lv-chordia/chords.json?url'
import { resample, SOXR_HQ } from '../pitch/resample'
import { createAnalyzer, PINNED, SAMPLE_RATE } from './lv/analyze'
import type { ChordRequest, ChordResponse } from './show-chords'

ort.env.wasm.numThreads = 1 // the page is not cross-origin isolated, so no shared-memory threads
ort.env.wasm.wasmPaths = { wasm: wasmUrl }

// every vendored DSP file as a build-time URL: nothing is fetched until the
// analyzer asks for the one plan the audio's tuning needs
const dspUrls = import.meta.glob('/src/vendor/lv-chordia/dsp/*', { query: '?url', import: 'default', eager: true }) as Record<string, string>

const reply = (msg: ChordResponse): void => self.postMessage(msg)

let analyzerLoading: Promise<ReturnType<typeof createAnalyzer>> | null = null

function getAnalyzer(): Promise<ReturnType<typeof createAnalyzer>> {
  analyzerLoading ??= (async () => {
    const manifestUrl = dspUrls['/src/vendor/lv-chordia/dsp/manifest.json']
    if (!manifestUrl) throw new Error('LV DSP manifest missing from the build')
    const res = await fetch(manifestUrl)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const index = await res.json() as { entries: { file: string; sha256: string; metadataSha256: string }[] }
    if (index.entries?.length !== 100) throw new Error('Expected the complete LV DSP table')
    const plans = new Map<string, { url: string; sha256: string }>()
    for (const entry of index.entries) {
      const binFile = entry.file.replace('.json', '.bin')
      const jsonUrl = dspUrls[`/src/vendor/lv-chordia/dsp/${entry.file}`]
      const binUrl = dspUrls[`/src/vendor/lv-chordia/dsp/${binFile}`]
      if (!jsonUrl || !binUrl) throw new Error(`LV DSP plan missing from the build: ${entry.file}`)
      plans.set(entry.file, { url: jsonUrl, sha256: entry.metadataSha256 })
      plans.set(binFile, { url: binUrl, sha256: entry.sha256 })
    }
    return createAnalyzer(ort, {
      model: { url: modelUrl, sha256: PINNED.model },
      dspIndex: { url: manifestUrl, sha256: PINNED.dspIndex },
      chords: { url: chordsUrl, sha256: PINNED.chords },
      plans,
    })
  })()
  analyzerLoading.catch(() => (analyzerLoading = null)) // a failed load is tried again next time
  return analyzerLoading
}

const running = new Map<number, AbortController>()

self.onmessage = async (e: MessageEvent<ChordRequest>) => {
  const msg = e.data
  if (msg.type === 'cancel') {
    running.get(msg.id)?.abort()
    return
  }
  const { id, mono, rate } = msg
  const controller = new AbortController()
  running.set(id, controller)
  let made: ReturnType<typeof createAnalyzer>
  try {
    made = await getAnalyzer()
    // load the model here, in the load phase: a download failure must say
    // "could not load", not "went wrong"
    await made.preload(controller.signal, (stage, frac) => reply({ id, type: 'progress', stage, frac }))
  } catch (err) {
    running.delete(id)
    const aborted = controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')
    if (aborted) reply({ id, type: 'aborted', stage: 'run', message: 'abort' })
    else reply({ id, type: 'error', stage: 'load', message: String(err) })
    return
  }
  try {
    // the analyzer wants canonical mono float32 PCM at 22,050 Hz
    const pcm = rate === SAMPLE_RATE ? mono : resample(mono, rate, SAMPLE_RATE, SOXR_HQ)
    const result = await made.analyze(pcm, {
      signal: controller.signal,
      onProgress: (stage, frac) => reply({ id, type: 'progress', stage, frac }),
    })
    reply({ id, type: 'done', chords: result.chords, tuning: result.tuning, durationSeconds: result.durationSeconds })
  } catch (err) {
    const aborted = controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')
    reply({ id, type: aborted ? 'aborted' : 'error', stage: 'run', message: String(err) })
  } finally {
    running.delete(id)
  }
}
